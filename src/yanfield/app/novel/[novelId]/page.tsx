"use client";

/**
 * 作品概览页：Hero（封面 + 信息 + 操作）、KPI 条、继续写作、卷进度、最近章节与侧栏卡片。
 * 宽屏展示全部统计；窄屏把快捷入口与导出收进顶端的移动快捷条。
 */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Archive, Download, Ellipsis, FlaskConical, Globe, Pencil, ShieldCheck, Target } from "lucide-react";
import AppShell from "@/components/layout/AppShell";
import { Progress, Skeleton, IconButton, Dropdown, Button, Badge } from "@/components/ui/kit";
import { useDataChanged, useApi } from "@/lib/client/api";
import { NOVEL_STATUS_LABEL, type StoryArchive, type NovelWritingStats, type ChapterSummary, type Volume, type Novel } from "@/lib/types";
import { useT } from "@/lib/i18n";
import { resolveCoverStyle } from "@/lib/cover";
import { formatWords, formatRelativeTime } from "@/lib/ui/cn";
import { useMediaQuery } from "@/lib/ui/hooks";
import { EditNovelDialog } from "@/components/library/EditNovelDialog";
import { ExportEpubDialog } from "@/components/library/ExportEpubDialog";
import { WritingStatsCard } from "@/components/library/WritingStatsCard";
import { downloadNovelExport } from "@/components/library/utils";
import { editorHref } from "@/components/library/types";
import {
  ContinueWritingCard,
  OverviewStats,
  QuickLinks,
  RecentChaptersCard,
  VolumeProgressCard,
  type ChapterEntry,
} from "@/components/library/OverviewSections";

type Translate = ReturnType<typeof useT>;

interface NovelTreeResponse {
  looseChapters: ChapterSummary[];
  volumes: (Volume & { chapters: ChapterSummary[] })[];
  novel: Novel;
}

interface ArchivesResponse {
  items: StoryArchive[];
}

/* ------------------------------------------------------------------ *
 * 状态页
 * ------------------------------------------------------------------ */

function LoadingState({ novelId }: { novelId: string }) {
  return (
    <AppShell novelId={novelId} active="overview">
      <div className="mx-auto w-full max-w-5xl space-y-4 px-4 py-6 md:px-8">
        <div className="grid gap-4 rounded-2xl border border-line bg-surface p-4 md:grid-cols-[96px_minmax(0,1fr)]">
          <Skeleton className="h-[132px] w-24" />
          <div className="space-y-2.5">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-4 w-full" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {["kpi-1", "kpi-2", "kpi-3", "kpi-4"].map((slot) => (
            <Skeleton key={slot} className="h-24 w-full" />
          ))}
        </div>
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    </AppShell>
  );
}

function MissingState({ novelId, reason, busy, onRetry, tr }: {
  novelId: string;
  reason: string | null;
  busy: boolean;
  onRetry: () => void;
  tr: Translate;
}) {
  return (
    <AppShell novelId={novelId} active="overview">
      <div className="mx-auto flex max-w-2xl flex-col items-center gap-4 px-4 py-20 text-center">
        <span className="grid size-12 place-items-center rounded-2xl bg-surface-2 text-ink-3">
          <Archive aria-hidden className="size-5" />
        </span>
        <div>
          <h1 className="font-serif text-[22px] text-ink">{tr("作品不存在或已被删除")}</h1>
          <p className="mt-1.5 max-w-md text-[12.5px] leading-6 text-ink-3">
            {reason ?? tr("检查一下书架，这本书也许已经被移除了。")}
          </p>
        </div>
        <div className="mt-1 flex items-center gap-2.5">
          <Button variant="secondary" loading={busy} onClick={onRetry}>
            {tr("重试")}
          </Button>
          <Link
            href="/library"
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-line bg-surface px-3.5 text-[12.5px] text-ink-2 transition-colors hover:border-line-strong hover:text-ink"
          >
            <ArrowLeft aria-hidden className="size-3.5" />
            {tr("返回书架")}
          </Link>
        </div>
      </div>
    </AppShell>
  );
}

/* ------------------------------------------------------------------ *
 * 窄屏快捷条
 * ------------------------------------------------------------------ */

function QuickBar({ novelId, tr }: { novelId: string; tr: Translate }) {
  const chip = "inline-flex h-8 items-center rounded-lg border border-line bg-surface px-3 text-[12.5px] text-ink-2";
  const jump = (query: string) => {
    window.location.assign(`/editor/${novelId}?tab=relations&${query}`);
  };
  const entries = [
    { label: tr("编辑信息"), icon: <Pencil className="size-3.5" />, onSelect: () => window.dispatchEvent(new CustomEvent("yanfield:novel-edit")) },
    { label: tr("导出 EPUB"), icon: <Download className="size-3.5" />, onSelect: () => window.dispatchEvent(new CustomEvent("yanfield:novel-epub")) },
    { separator: true as const },
    { label: tr("宇宙与资产"), icon: <Globe className="size-3.5" />, onSelect: () => jump("universe=1") },
    { label: tr("审阅与试读"), icon: <ShieldCheck className="size-3.5" />, onSelect: () => jump("review=1") },
    { label: tr("剧情沙盘"), icon: <FlaskConical className="size-3.5" />, onSelect: () => jump("sandbox=1") },
  ];
  return (
    <div className="flex items-center gap-2 md:hidden">
      <Link href={`/editor/${novelId}?tab=outline`} className={chip}>
        {tr("章纲")}
      </Link>
      <Link href={`/editor/${novelId}?tab=codex`} className={chip}>
        {tr("设定")}
      </Link>
      <Button variant="secondary" size="sm" icon={<Download className="size-3.5" />} onClick={() => downloadNovelExport(novelId, { scope: "book", format: "md" })}>
        {tr("导出")}
      </Button>
      <div className="ml-auto">
        <Dropdown
          width={200}
          items={entries}
          trigger={
            <IconButton label={tr("更多桌面工具")}>
              <Ellipsis className="size-4" />
            </IconButton>
          }
        />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Hero
 * ------------------------------------------------------------------ */

function HeroCard({ novel, lastChapterId, onEdit, tr }: {
  novel: Novel;
  lastChapterId?: string;
  onEdit: () => void;
  tr: Translate;
}) {
  const cover = resolveCoverStyle(novel.coverKey);
  const monogram = Array.from(novel.title)[0] ?? "易";
  const synopsis = novel.synopsis || tr("还没有写简介。点右侧「编辑信息」补上一句话，让书架更有存在感。");
  const updatedLabel = tr("最近更新 {time}", { time: formatRelativeTime(novel.updatedAt) });
  const badges: Array<{ id: string; label: string; tone: "accent" | "jade" | "default" }> = [
    { id: "genre", label: tr(novel.genre), tone: "accent" },
    { id: "status", label: tr(NOVEL_STATUS_LABEL[novel.status]), tone: novel.status === "completed" ? "jade" : "default" },
  ];

  return (
    <section className="hidden overflow-hidden rounded-2xl border border-line bg-surface shadow-xs md:block">
      <div className="flex gap-4 p-4">
        <div
          className="relative h-[144px] w-24 shrink-0 overflow-hidden rounded-2xl shadow-paper"
          style={{ backgroundImage: `linear-gradient(155deg, ${cover.from}, ${cover.to})` }}
        >
          <span className="absolute left-2 top-2 rounded-md px-1.5 py-0.5 text-[9px] tracking-[0.16em]" style={{ backgroundColor: "rgba(0,0,0,0.16)", color: cover.ink }}>
            {tr(cover.label)}
          </span>
          <span className="absolute inset-x-0 bottom-2 text-center font-serif text-[34px] leading-none" style={{ color: cover.ink }}>
            {monogram}
          </span>
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            {badges.map((badge) => (
              <Badge key={badge.id} tone={badge.tone}>{badge.label}</Badge>
            ))}
            <span className="text-[11px] text-ink-3">{updatedLabel}</span>
          </div>

          <div className="space-y-1.5">
            <h1 className="font-serif text-[28px] leading-tight tracking-tight text-ink sm:text-[34px]">{novel.title}</h1>
            {novel.subtitle ? <p className="text-[13px] text-ink-3">{novel.subtitle}</p> : null}
          </div>

          <p className="max-w-3xl text-[12.5px] leading-6 text-ink-2 sm:line-clamp-3">{synopsis}</p>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button size="sm" variant="secondary" icon={<Pencil className="size-3.5" />} onClick={onEdit}>
              {tr("编辑信息")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<Download className="size-4" />}
              onClick={() => downloadNovelExport(novel.id, { scope: "book", format: "md" })}
            >
              {tr("导出全书")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon={<Download className="size-4" />}
              onClick={() => window.dispatchEvent(new CustomEvent("yanfield:novel-epub"))}
            >
              {tr("导出 EPUB")}
            </Button>
            <Link
              href={editorHref(novel.id, lastChapterId)}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-accent/40 bg-accent-soft px-3 text-[12.5px] font-medium text-accent transition-colors hover:bg-accent-soft/80"
            >
              <Pencil aria-hidden className="size-3.5" />
              {tr("打开编辑器")}
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ *
 * 侧栏卡片
 * ------------------------------------------------------------------ */

function GoalCard({ percent, goal, words, createdAt, updatedAt, chapters, onAdjust, tr }: {
  percent: number;
  goal: number;
  words: number;
  createdAt: string;
  updatedAt: string;
  chapters: number;
  onAdjust: () => void;
  tr: Translate;
}) {
  const facts: Array<[string, string]> = [
    [tr("开始创作"), formatRelativeTime(createdAt)],
    [tr("最近更新"), formatRelativeTime(updatedAt)],
    [tr("平均章长"), chapters > 0 ? tr("{words} 字", { words: formatWords(Math.round(words / chapters)) }) : "—"],
  ];
  const goalLine = goal > 0
    ? tr("{current} / {goal} 字", { current: formatWords(words), goal: formatWords(goal) })
    : tr("尚未设置目标字数（在编辑信息里补充）");

  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-xs">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
            <Target aria-hidden className="size-3.5 text-ink-3" />
            {tr("写作目标")}
          </h3>
          <p className="mt-1 text-[10.5px] text-ink-3">{goalLine}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span className="font-mono text-[11px] text-ink-2">{percent}%</span>
          <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10.5px]" onClick={onAdjust}>
            {tr("调整")}
          </Button>
        </div>
      </div>

      <Progress value={percent} max={100} tone="gold" className="mt-3" />

      <dl className="mt-3 grid grid-cols-3 gap-2 border-t border-line pt-3">
        {facts.map(([term, value]) => (
          <div key={term} className="min-w-0">
            <dt className="text-[10px] text-ink-3">{term}</dt>
            <dd className="mt-0.5 truncate text-[11px] text-ink-2">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function FilesCard({ novelId, fresh, stale, pending, tr }: {
  novelId: string;
  fresh: number;
  stale: number;
  pending: number;
  tr: Translate;
}) {
  const rows: Array<{ label: string; count: number }> = [
    { label: tr("最新档案"), count: fresh },
    { label: tr("待更新"), count: stale },
    { label: tr("待提取"), count: pending },
  ];
  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 font-medium text-[12.5px] text-ink">
          <Archive aria-hidden className="size-3.5 text-ink-3" />
          {tr("故事档案")}
        </h3>
        <Link className="text-[11px] text-accent transition-opacity hover:opacity-80" href={`/editor/${novelId}?tab=archives`}>
          {tr("查看")}
        </Link>
      </div>

      <dl className="mt-3 grid grid-cols-3 gap-2">
        {rows.map((row) => (
          <div key={row.label} className="rounded-xl bg-surface-2 px-2 py-2 text-center">
            <dt className="text-[10px] text-ink-3">{row.label}</dt>
            <dd className="mt-0.5 font-serif text-[16px] leading-none text-ink">{row.count}</dd>
          </div>
        ))}
      </dl>

      <p className="mt-3 text-[10.5px] leading-5 text-ink-4">
        {tr("每写完一章提取一次，角色状态与数值总账才不走丢。")}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 页面
 * ------------------------------------------------------------------ */

export default function NovelOverviewPage() {
  const params = useParams<{ novelId: string }>();
  const novelId = params?.novelId ?? "";
  const tr = useT();
  const narrow = useMediaQuery("(max-width: 767px)");

  const novelQuery = useApi<Novel>(novelId ? `/api/novels/${novelId}` : null);
  const treeQuery = useApi<NovelTreeResponse>(novelId ? `/api/novels/${novelId}/tree?view=summary` : null);
  const archiveQuery = useApi<ArchivesResponse>(novelId ? `/api/archives?novelId=${encodeURIComponent(novelId)}` : null);

  const [liveStats, setWritingStats] = useState<NovelWritingStats | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [epubOpen, setEpubOpen] = useState(false);
  const [focusWordGoal, setFocusWordGoal] = useState(false);

  useDataChanged(() => {
    void novelQuery.refresh();
    void treeQuery.refresh();
    void archiveQuery.refresh();
  }, ["novels", "chapters", "archives"]);

  const novel = novelQuery.data ?? treeQuery.data?.novel;
  const volumes = treeQuery.data?.volumes ?? [];
  const looseChapters = treeQuery.data?.looseChapters ?? [];
  const todayCount = liveStats && liveStats.novelId === novelId ? liveStats.todayWords : 0;

  const entries = useMemo<ChapterEntry[]>(() => {
    const collected: ChapterEntry[] = [];
    for (const volume of volumes) {
      for (const chapter of volume.chapters) collected.push({ chapter, volumeTitle: volume.title });
    }
    for (const chapter of looseChapters) collected.push({ chapter, volumeTitle: tr("未分卷") });
    return collected.sort((a, b) => b.chapter.updatedAt.localeCompare(a.chapter.updatedAt));
  }, [looseChapters, tr, volumes]);

  // 窄屏快捷菜单通过自定义事件回传：页面接住后打开弹窗，组件本身不持有公开开关
  useEffect(() => {
    const askEdit = () => {
      setFocusWordGoal(false);
      setEditOpen(true);
    };
    const askEpub = () => setEpubOpen(true);
    window.addEventListener("yanfield:novel-edit", askEdit);
    window.addEventListener("yanfield:novel-epub", askEpub);
    return () => {
      window.removeEventListener("yanfield:novel-edit", askEdit);
      window.removeEventListener("yanfield:novel-epub", askEpub);
    };
  }, []);

  if (novel === undefined && novelQuery.loading) return <LoadingState novelId={novelId} />;
  if (novel === undefined) {
    return (
      <MissingState
        novelId={novelId}
        reason={novelQuery.error}
        busy={novelQuery.loading}
        onRetry={() => void novelQuery.refresh()}
        tr={tr}
      />
    );
  }

  const archives = archiveQuery.data?.items ?? [];
  const totalWords = entries.reduce((sum, entry) => sum + entry.chapter.wordCount, 0);
  const doneChapters = entries.filter((entry) => entry.chapter.status === "done").length;
  const chapterCount = entries.length;
  const archiveRate = chapterCount > 0 ? Math.min(100, Math.round((archives.length / chapterCount) * 100)) : 0;
  const lastChapter = entries[0] ?? null;
  const editorBase = `/editor/${novelId}`;
  const countBy = (status: StoryArchive["status"]) => archives.filter((item) => item.status === status).length;
  const goalWords = novel.wordGoal > 0 ? novel.wordGoal : 0;
  const goalPct = goalWords > 0 ? Math.min(100, Math.round((totalWords / goalWords) * 100)) : 0;
  const openEditorInfo = (goal: boolean) => () => {
    setFocusWordGoal(goal);
    setEditOpen(true);
  };

  return (
    <AppShell novelId={novelId} active="overview">
      <div className="mx-auto w-full max-w-6xl space-y-5 px-4 py-6 md:px-8">
        {narrow ? <QuickBar novelId={novelId} tr={tr} /> : null}
        <HeroCard novel={novel} lastChapterId={lastChapter?.chapter.id} onEdit={openEditorInfo(false)} tr={tr} />

        <div className="hidden md:block">
          {treeQuery.loading && treeQuery.data === undefined ? (
            <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
              {["a", "b", "c", "d"].map((slot) => (
                <Skeleton key={slot} className="h-24 w-full" />
              ))}
            </div>
          ) : (
            <OverviewStats
              totalWords={totalWords}
              chapterCount={chapterCount}
              doneChapters={doneChapters}
              volumeCount={volumes.length}
              archiveCount={archives.length}
              archiveRate={archiveRate}
              todayWords={todayCount}
            />
          )}
          <WritingStatsCard key={novel.id} novelId={novel.id} onStats={setWritingStats} />
        </div>

        {treeQuery.error ? (
          <div className="flex items-center gap-3 rounded-2xl border border-danger/30 bg-danger/5 px-4 py-3">
            <p className="min-w-0 flex-1 text-[12px] leading-5 text-danger">{tr("目录读取失败：{error}", { error: treeQuery.error })}</p>
            <Button size="sm" variant="ghost" onClick={() => void treeQuery.refresh()}>
              {tr("重试")}
            </Button>
          </div>
        ) : null}

        <div className="hidden sm:block">
          <ContinueWritingCard
            editorHref={lastChapter ? editorHref(novelId, lastChapter.chapter.id) : editorBase}
            lastChapter={lastChapter}
            todayWords={todayCount}
          />
        </div>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-4">
            <div className="hidden md:block">
              <VolumeProgressCard volumes={volumes} looseChapters={looseChapters} editorBase={editorBase} />
            </div>
            <RecentChaptersCard chapters={entries.slice(0, 6)} editorBase={editorBase} />
          </div>

          <aside className="hidden space-y-4 md:block">
            <QuickLinks novelId={novelId} />
            <GoalCard
              percent={goalPct}
              goal={goalWords}
              words={totalWords}
              chapters={chapterCount}
              createdAt={novel.createdAt}
              updatedAt={novel.updatedAt}
              onAdjust={openEditorInfo(true)}
              tr={tr}
            />
            <FilesCard
              novelId={novelId}
              fresh={countBy("fresh")}
              stale={countBy("stale")}
              pending={countBy("pending")}
              tr={tr}
            />
          </aside>
        </div>
      </div>

      <ExportEpubDialog
        open={epubOpen}
        novelId={novel.id}
        volumes={volumes}
        looseChapters={looseChapters}
        onClose={() => setEpubOpen(false)}
      />
      <EditNovelDialog
        novel={novel}
        open={editOpen}
        focusField={focusWordGoal ? "wordGoal" : "title"}
        onSaved={(updated) => {
          novelQuery.setData(updated);
          setEditOpen(false);
        }}
        onClose={() => setEditOpen(false)}
      />
    </AppShell>
  );
}
