"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Archive, Download, Ellipsis, FlaskConical, Globe, Pencil, ShieldCheck, Target } from "lucide-react";
import AppShell from "@/components/layout/AppShell";
import { Badge, Button, Card, Dropdown, IconButton, Progress, Skeleton } from "@/components/ui/kit";
import { useApi, useDataChanged } from "@/lib/client/api";
import {
  NOVEL_STATUS_LABEL,
  type ChapterSummary,
  type Novel,
  type NovelWritingStats,
  type StoryArchive,
  type Volume,
} from "@/lib/types";
import { resolveCoverStyle } from "@/lib/cover";
import { useT } from "@/lib/i18n";
import { formatRelativeTime, formatWords } from "@/lib/ui/cn";
import { useMediaQuery } from "@/lib/ui/hooks";
import { EditNovelDialog } from "@/components/library/EditNovelDialog";
import { editorHref } from "@/components/library/types";
import { downloadNovelExport } from "@/components/library/utils";
import { ExportEpubDialog } from "@/components/library/ExportEpubDialog";
import { WritingStatsCard } from "@/components/library/WritingStatsCard";
import {
  ContinueWritingCard,
  OverviewStats,
  QuickLinks,
  RecentChaptersCard,
  VolumeProgressCard,
  type ChapterEntry,
} from "@/components/library/OverviewSections";

interface NovelTreeResponse {
  novel: Novel;
  volumes: (Volume & { chapters: ChapterSummary[] })[];
  looseChapters: ChapterSummary[];
}

interface ArchivesResponse {
  items: StoryArchive[];
}

export default function NovelOverviewPage() {
  const params = useParams<{ novelId: string }>();
  const novelId = params?.novelId ?? "";
  const tr = useT();
  const narrow = useMediaQuery("(max-width: 767px)");

  const novelApi = useApi<Novel>(novelId ? `/api/novels/${novelId}` : null);
  const treeApi = useApi<NovelTreeResponse>(novelId ? `/api/novels/${novelId}/tree?view=summary` : null);
  const archivesApi = useApi<ArchivesResponse>(
    novelId ? `/api/archives?novelId=${encodeURIComponent(novelId)}` : null,
  );
  const [writingStats, setWritingStats] = React.useState<NovelWritingStats | null>(null);
  const [editOpen, setEditOpen] = React.useState(false);
  const [epubOpen, setEpubOpen] = React.useState(false);
  const [focusWordGoal, setFocusWordGoal] = React.useState(false);

  useDataChanged(
    () => {
      void novelApi.refresh();
      void treeApi.refresh();
      void archivesApi.refresh();
    },
    ["novels", "chapters", "archives"],
  );

  const novel = novelApi.data ?? treeApi.data?.novel;
  const todayWords = writingStats && writingStats.novelId === novelId ? writingStats.todayWords : 0;
  const volumes = treeApi.data?.volumes ?? [];
  const looseChapters = treeApi.data?.looseChapters ?? [];

  const chapterEntries = React.useMemo<ChapterEntry[]>(() => {
    const entries: ChapterEntry[] = [];
    volumes.forEach((volume) => {
      volume.chapters.forEach((chapter) => entries.push({ chapter, volumeTitle: volume.title }));
    });
    looseChapters.forEach((chapter) => entries.push({ chapter, volumeTitle: tr("未分卷") }));
    return entries.sort((a, b) => b.chapter.updatedAt.localeCompare(a.chapter.updatedAt));
  }, [looseChapters, tr, volumes]);

  const chapterCount = chapterEntries.length;
  const totalWords = chapterEntries.reduce((sum, entry) => sum + entry.chapter.wordCount, 0);
  const doneChapters = chapterEntries.filter((entry) => entry.chapter.status === "done").length;
  const archives = archivesApi.data?.items ?? [];
  const archiveCount = archives.length;
  const archiveRate = chapterCount > 0 ? Math.min(100, Math.round((archiveCount / chapterCount) * 100)) : 0;
  const lastChapter = chapterEntries[0] ?? null;
  const editorBase = `/editor/${novelId}`;

  const staleCount = archives.filter((archive) => archive.status === "stale").length;
  const pendingCount = archives.filter((archive) => archive.status === "pending").length;
  const freshCount = archives.filter((archive) => archive.status === "fresh").length;

  if (!novel && novelApi.loading) {
    return (
      <AppShell novelId={novelId} active="overview">
        <div className="mx-auto w-full max-w-6xl space-y-4 px-4 py-6 md:px-8">
          <Skeleton className="h-32 w-full" />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((item) => (
              <Skeleton key={item} className="h-24 w-full" />
            ))}
          </div>
          <Skeleton className="h-20 w-full" />
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
            <Skeleton className="h-72 w-full" />
            <Skeleton className="h-72 w-full" />
          </div>
        </div>
      </AppShell>
    );
  }

  if (!novel) {
    return (
      <AppShell novelId={novelId} active="overview">
        <div className="mx-auto flex w-full max-w-3xl flex-col items-center gap-4 px-4 py-24 text-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-surface-2 text-ink-3">
            <Archive className="size-5" aria-hidden />
          </span>
          <div>
            <h1 className="font-serif text-xl text-ink">{tr("作品不存在或已被删除")}</h1>
            <p className="mt-1.5 text-[12.5px] text-ink-3">
              {novelApi.error ?? tr("检查一下书架，这本书也许已经被移除了。")}
            </p>
          </div>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => void novelApi.refresh()} loading={novelApi.loading}>
              {tr("重试")}
            </Button>
            <Link
              href="/library"
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line bg-surface px-4 text-[13px] text-ink-2 transition-colors hover:border-line-strong hover:text-ink"
            >
              <ArrowLeft className="size-3.5" aria-hidden />
              {tr("返回书架")}
            </Link>
          </div>
        </div>
      </AppShell>
    );
  }

  const cover = resolveCoverStyle(novel.coverKey);
  const wordGoal = novel.wordGoal > 0 ? novel.wordGoal : 0;
  const goalPercent = wordGoal > 0 ? Math.min(100, Math.round((totalWords / wordGoal) * 100)) : 0;

  return (
    <AppShell novelId={novelId} active="overview">
      <div className="mx-auto w-full max-w-6xl space-y-4 px-4 py-6 md:px-8">
        {/* 窄屏首屏：一行轻量快捷入口（章纲 / 设定 / 导出），桌面重功能收进 ⋯ */}
        {narrow ? (
          <div className="flex items-center gap-2 md:hidden">
            <Link href={`/editor/${novelId}?tab=outline`} className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-[12.5px] text-ink-2">{tr("章纲")}</Link>
            <Link href={`/editor/${novelId}?tab=codex`} className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-[12.5px] text-ink-2">{tr("设定")}</Link>
            <Button variant="secondary" size="sm" icon={<Download className="size-3.5" />} onClick={() => downloadNovelExport(novel.id, { format: "md", scope: "book" })}>{tr("导出")}</Button>
            <div className="ml-auto">
              <Dropdown
                width={200}
                trigger={<IconButton label={tr("更多桌面工具")}><Ellipsis className="size-4" /></IconButton>}
                items={[
                  { label: tr("编辑信息"), icon: <Pencil className="size-3.5" />, onSelect: () => { setFocusWordGoal(false); setEditOpen(true); } },
                  { label: tr("导出 EPUB"), icon: <Download className="size-3.5" />, onSelect: () => setEpubOpen(true) },
                  { separator: true },
                  { label: tr("宇宙与资产"), icon: <Globe className="size-3.5" />, onSelect: () => { window.location.href = `/editor/${novelId}?tab=relations&universe=1`; } },
                  { label: tr("审阅与试读"), icon: <ShieldCheck className="size-3.5" />, onSelect: () => { window.location.href = `/editor/${novelId}?tab=relations&review=1`; } },
                  { label: tr("剧情沙盘"), icon: <FlaskConical className="size-3.5" />, onSelect: () => { window.location.href = `/editor/${novelId}?tab=relations&sandbox=1`; } },
                ]}
              />
            </div>
          </div>
        ) : null}
        {/* 作品头部：窄屏隐藏（AppShell 作品 titlebar 已是单行「← + 书名」，避免叠罗汉） */}
        <section className="hidden gap-4 md:flex">
          <div
            className="hidden w-24 shrink-0 overflow-hidden rounded-md shadow-paper sm:block"
            style={{
              backgroundImage: `linear-gradient(160deg, ${cover.from}, ${cover.to})`,
            }}
          >
            <div className="flex h-full min-h-[128px] flex-col items-center justify-between p-2.5">
              <span className="font-serif text-[32px] leading-none" style={{ color: cover.ink }}>
                {Array.from(novel.title)[0] ?? "砚"}
              </span>
              <span
                className="rounded-sm px-1.5 py-0.5 text-[9px] tracking-[0.16em]"
                style={{ color: cover.ink, backgroundColor: "rgba(0,0,0,0.18)" }}
              >
                {tr(cover.label)}
              </span>
            </div>
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone="accent">{tr(novel.genre)}</Badge>
              <Badge tone={novel.status === "completed" ? "jade" : "default"}>
                {tr(NOVEL_STATUS_LABEL[novel.status])}
              </Badge>
              <span className="text-[11px] text-ink-3">{tr("最近更新 {time}", { time: formatRelativeTime(novel.updatedAt) })}</span>
            </div>
            <h1 className="mt-1.5 font-serif text-[26px] leading-tight text-ink sm:text-[32px]">{novel.title}</h1>
            {novel.subtitle ? <p className="mt-1 text-[13px] text-ink-3">{novel.subtitle}</p> : null}
            <p className="mt-2 max-w-3xl text-[12.5px] leading-6 text-ink-2 sm:line-clamp-3">
              {novel.synopsis || tr("还没有写简介。点右侧「编辑信息」补上一句话，让书架更有存在感。")}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-1.5 sm:gap-2">
              <Button
                variant="secondary"
                size="sm"
                icon={<Pencil className="size-3.5" />}
                onClick={() => {
                  setFocusWordGoal(false);
                  setEditOpen(true);
                }}
              >
                {tr("编辑信息")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<Download className="size-3.5" />}
                onClick={() => downloadNovelExport(novel.id, { format: "md", scope: "book" })}
              >
                {tr("导出全书")}
              </Button>
              <Button variant="secondary" size="sm" icon={<Download className="size-3.5" />} onClick={() => setEpubOpen(true)}>
                {tr("导出 EPUB")}
              </Button>
              <Link
                href={editorHref(novel.id, lastChapter?.chapter.id)}
                className="hidden h-8 items-center gap-1.5 rounded-md border border-accent/40 bg-accent-soft px-3 text-[12.5px] font-medium text-accent transition-colors hover:bg-accent-soft/70 sm:inline-flex"
              >
                <Pencil className="size-3.5" aria-hidden />
                {tr("打开编辑器")}
              </Link>
            </div>
          </div>
        </section>

        {/* 统计 + 写作统计：窄屏隐藏 4 块 KPI 大卡与重复统计卡 */}
        <div className="hidden md:block">
        {treeApi.loading && !treeApi.data ? (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((item) => (
              <Skeleton key={item} className="h-[100px] w-full" />
            ))}
          </div>
        ) : (
          <OverviewStats
            totalWords={totalWords}
            chapterCount={chapterCount}
            doneChapters={doneChapters}
            volumeCount={volumes.length}
            archiveCount={archiveCount}
            archiveRate={archiveRate}
            todayWords={todayWords}
          />
        )}

        <WritingStatsCard key={novel.id} novelId={novel.id} onStats={setWritingStats} />
        </div>

        {treeApi.error ? (
          <Card className="flex items-center justify-between gap-3 border-danger/30 bg-danger/5 p-3.5">
            <p className="text-[12px] text-danger">{tr("目录加载失败：{error}", { error: treeApi.error })}</p>
            <Button variant="ghost" size="sm" onClick={() => void treeApi.refresh()}>
              {tr("重试")}
            </Button>
          </Card>
        ) : null}

        {/* 窄屏隐藏：顶栏「继续写作」与 Tab「写作」已覆盖同一入口，避免中段重复大横幅 */}
        <div className="hidden sm:block">
          <ContinueWritingCard
            editorHref={lastChapter ? editorHref(novelId, lastChapter.chapter.id) : editorBase}
            lastChapter={lastChapter}
            todayWords={todayWords}
          />
        </div>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-4">
            <div className="hidden md:block"><VolumeProgressCard volumes={volumes} looseChapters={looseChapters} editorBase={editorBase} /></div>
            <RecentChaptersCard chapters={chapterEntries.slice(0, 6)} editorBase={editorBase} />
          </div>

          <aside className="hidden space-y-4 md:block">
            <QuickLinks novelId={novelId} />

            <Card className="p-3.5 sm:p-4">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
                  <Target className="size-3.5 text-ink-3" aria-hidden />
                  {tr("写作目标")}
                </h3>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10.5px] text-ink-3">{goalPercent}%</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-1.5 text-[10.5px]"
                    onClick={() => {
                      setFocusWordGoal(true);
                      setEditOpen(true);
                    }}
                  >
                    {tr("调整")}
                  </Button>
                </div>
              </div>
              <Progress value={goalPercent} max={100} tone="gold" className="mt-2.5" />
              <p className="mt-2 text-[10.5px] text-ink-3">
                {wordGoal > 0 ? tr("{current} / {goal} 字", { current: formatWords(totalWords), goal: formatWords(wordGoal) }) : tr("尚未设置目标字数（在编辑信息里补充）")}
              </p>
              <dl className="mt-3 space-y-1.5 border-t border-line pt-3 text-[11px]">
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-3">{tr("开始创作")}</dt>
                  <dd className="text-ink-2">{formatRelativeTime(novel.createdAt)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-3">{tr("最近更新")}</dt>
                  <dd className="text-ink-2">{formatRelativeTime(novel.updatedAt)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-3">{tr("平均章长")}</dt>
                  <dd className="text-ink-2">
                    {chapterCount > 0 ? tr("{words} 字", { words: formatWords(Math.round(totalWords / chapterCount)) }) : "—"}
                  </dd>
                </div>
              </dl>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
                  <Archive className="size-3.5 text-ink-3" aria-hidden />
                  {tr("故事档案")}
                </h3>
                <Link
                  href={`/editor/${novelId}?tab=archives`}
                  className="text-[11px] text-accent transition-opacity hover:opacity-80"
                >
                  {tr("查看")}
                </Link>
              </div>
              <div className="mt-2.5 space-y-1.5 text-[11.5px]">
                <div className="flex items-center justify-between">
                  <span className="text-ink-3">{tr("最新档案")}</span>
                  <Badge tone="jade">{freshCount}</Badge>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-ink-3">{tr("待更新")}</span>
                  <Badge tone="gold">{staleCount}</Badge>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-ink-3">{tr("待提取")}</span>
                  <Badge tone="default">{pendingCount}</Badge>
                </div>
              </div>
              <p className="mt-2.5 text-[10.5px] leading-5 text-ink-3">
                {tr("写完一章就提取一次档案，角色状态与数值总账不会走丢。")}
              </p>
            </Card>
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
        open={editOpen}
        novel={novel}
        focusField={focusWordGoal ? "wordGoal" : "title"}
        onClose={() => setEditOpen(false)}
        onSaved={(updated) => {
          novelApi.setData(updated);
          setEditOpen(false);
        }}
      />
    </AppShell>
  );
}
