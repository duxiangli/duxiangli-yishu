"use client";

import * as React from "react";
import Link from "next/link";
import {
  Archive,
  ArrowRight,
  BookOpen,
  CircleCheck,
  FlaskConical,
  Globe,
  Layers,
  ListTree,
  PenLine,
  ScrollText,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import { Badge, Card, Progress } from "@/components/ui/kit";
import { LinkPendingIcon } from "@/components/ui/LinkPendingIcon";
import { CHAPTER_STATUS_LABEL, type Chapter, type ChapterSummary } from "@/lib/types";
import { useT } from "@/lib/i18n";
import { cn, formatRelativeTime, formatWords } from "@/lib/ui/cn";

export interface ChapterEntry {
  chapter: ChapterSummary;
  volumeTitle: string;
}

/* ============================== 统计卡 ============================== */

export interface OverviewStatsProps {
  totalWords: number;
  chapterCount: number;
  doneChapters: number;
  volumeCount: number;
  archiveCount: number;
  archiveRate: number;
  todayWords: number;
}

interface StatItem {
  label: string;
  value: string;
  unit?: string;
  hint: string;
  icon: LucideIcon;
  tone: "accent" | "jade" | "gold";
}

const STAT_TONE: Record<StatItem["tone"], string> = {
  accent: "bg-accent-soft text-accent",
  jade: "bg-jade-soft text-jade",
  gold: "bg-gold-soft text-gold",
};

export function OverviewStats({
  totalWords,
  chapterCount,
  doneChapters,
  volumeCount,
  archiveCount,
  archiveRate,
  todayWords,
}: OverviewStatsProps) {
  const tr = useT();
  const items: StatItem[] = [
    {
      label: tr("总字数"),
      value: formatWords(totalWords),
      unit: tr("字", { count: totalWords }),
      hint: todayWords > 0 ? tr("今日 +{words}", { words: formatWords(todayWords) }) : tr("今天还没动笔"),
      icon: PenLine,
      tone: "accent",
    },
    {
      label: tr("章节数"),
      value: String(chapterCount),
      unit: tr("章", { count: chapterCount }),
      hint: tr("{count} 卷", { count: volumeCount }),
      icon: Layers,
      tone: "jade",
    },
    {
      label: tr("已完稿"),
      value: String(doneChapters),
      unit: tr("章", { count: doneChapters }),
      hint:
        chapterCount > 0
          ? tr("{percent}% 完稿率", { percent: Math.round((doneChapters / chapterCount) * 100) })
          : tr("还没有章节"),
      icon: CircleCheck,
      tone: "jade",
    },
    {
      label: tr("故事档案"),
      value: `${archiveRate}%`,
      hint: tr("{done} / {total} 章有档案", { done: archiveCount, total: chapterCount }),
      icon: Archive,
      tone: "gold",
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
      {items.map(({ label, value, unit, hint, icon: Icon, tone }) => (
        <Card key={label} className="rounded-[12px] p-3 sm:rounded-[14px] sm:p-4" hover>
          {/* 窄屏：图标+标签+数字挤一行；sm 起还原「标签/图标 → 数字 → 副文案」的原版三段式 */}
          <div className="flex items-center justify-between gap-2 sm:block">
            <span className="flex min-w-0 items-center gap-1 sm:justify-between">
              <span className={cn("order-1 flex size-5 shrink-0 items-center justify-center rounded-sm sm:order-2 sm:size-6", STAT_TONE[tone])}>
                <Icon className="size-3 sm:size-3.5" aria-hidden />
              </span>
              <span className="order-2 truncate text-[11px] text-ink-3 sm:order-1 sm:text-[11.5px]">{label}</span>
            </span>
            <span className="shrink-0 font-serif text-[19px] leading-none text-ink sm:mt-2 sm:block sm:text-[28px]">
              {value}
              {unit ? <span className="ml-0.5 text-[11px] font-normal text-ink-3 sm:text-[12px]">{unit}</span> : null}
            </span>
          </div>
          <p className="mt-1.5 truncate text-[10.5px] text-ink-3 sm:mt-2 sm:text-[11px]">{hint}</p>
        </Card>
      ))}
    </div>
  );
}

/* ============================== 继续写作 ============================== */

export interface ContinueWritingCardProps {
  editorHref: string;
  lastChapter: ChapterEntry | null;
  todayWords: number;
}

export function ContinueWritingCard({ editorHref, lastChapter, todayWords }: ContinueWritingCardProps) {
  const tr = useT();
  return (
    <Card className="relative overflow-hidden border-accent/20 bg-accent-soft/40 p-4 sm:p-5">
      <div
        aria-hidden
        className="pointer-events-none absolute -right-10 -top-12 size-40 rounded-full bg-accent/[0.07] blur-2xl"
      />
      <div className="relative flex flex-col gap-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-accent">{tr("继续写作")}</p>
          <h2 className="mt-1.5 truncate font-serif text-[20px] leading-snug text-ink sm:text-[22px]">
            {lastChapter ? lastChapter.chapter.title : tr("从第一章开始")}
          </h2>
          <p className="mt-1 truncate text-[11.5px] text-ink-3">
            {lastChapter
              ? tr("{volume} · 上次更新 {time} · {words} 字", {
                  volume: lastChapter.volumeTitle,
                  time: formatRelativeTime(lastChapter.chapter.updatedAt),
                  words: formatWords(lastChapter.chapter.wordCount),
                })
              : tr("还没有章节，打开编辑器写下第一句。")}
            {todayWords > 0 ? tr(" · 今日已写 {words} 字", { words: formatWords(todayWords) }) : ""}
          </p>
        </div>
        <Link
          href={editorHref}
          className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-md bg-accent px-5 text-[14px] font-medium text-accent-ink shadow-card transition-colors hover:bg-accent-hover"
        >
          <LinkPendingIcon className="size-4">
            <PenLine className="size-4" aria-hidden />
          </LinkPendingIcon>
          {tr("继续写作")}
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      </div>
    </Card>
  );
}

/* ============================== 卷进度 ============================== */

export interface VolumeProgressCardProps {
  volumes: { id: string; title: string; chapters: ChapterSummary[] }[];
  looseChapters: ChapterSummary[];
  editorBase: string;
}

export function VolumeProgressCard({ volumes, looseChapters, editorBase }: VolumeProgressCardProps) {
  const tr = useT();
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex items-center justify-between">
        <h3 className="text-[13.5px] font-medium text-ink">{tr("卷进度")}</h3>
        <span className="text-[11px] text-ink-3">{tr("{count} 卷", { count: volumes.length })}</span>
      </div>
      <div className="mt-3.5 space-y-4">
        {volumes.map((volume) => {
          const chapterCount = volume.chapters.length;
          const done = volume.chapters.filter((chapter) => chapter.status === "done").length;
          const words = volume.chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0);
          const percent = chapterCount > 0 ? Math.round((done / chapterCount) * 100) : 0;
          return (
            <div key={volume.id}>
              <div className="flex items-baseline justify-between gap-2">
                <Link
                  href={`${editorBase}${volume.chapters[0] ? `?chapterId=${volume.chapters[0].id}` : ""}`}
                  className="truncate text-[12.5px] text-ink-2 transition-colors hover:text-accent"
                >
                  {volume.title}
                </Link>
                <span className="shrink-0 font-mono text-[10.5px] text-ink-3">
                  {tr("{done}/{total} 章 · {words}", { done, total: chapterCount, words: formatWords(words) })}
                </span>
              </div>
              <Progress value={percent} max={100} tone={percent === 100 ? "jade" : "accent"} className="mt-1.5" />
            </div>
          );
        })}

        {volumes.length === 0 ? (
          <p className="rounded-md border border-dashed border-line px-3 py-6 text-center text-[12px] text-ink-3">
            {tr("还没有分卷。去大纲里创建第一卷吧。")}
          </p>
        ) : null}

        {looseChapters.length > 0 ? (
          <div>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[12.5px] text-ink-2">{tr("未分卷章节")}</span>
              <span className="shrink-0 font-mono text-[10.5px] text-ink-3">{tr("{count} 章", { count: looseChapters.length })}</span>
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1">
              {looseChapters.slice(0, 8).map((chapter) => (
                <Link
                  key={chapter.id}
                  href={`${editorBase}?chapterId=${chapter.id}`}
                  className="rounded-sm border border-line bg-surface-2 px-1.5 py-0.5 text-[10.5px] text-ink-3 transition-colors hover:border-line-strong hover:text-ink"
                >
                  {chapter.title}
                </Link>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

/* ============================== 最近章节 ============================== */

const STATUS_TONE: Record<Chapter["status"], "default" | "gold" | "jade"> = {
  draft: "default",
  revising: "gold",
  done: "jade",
};

export interface RecentChaptersCardProps {
  chapters: ChapterEntry[];
  editorBase: string;
}

export function RecentChaptersCard({ chapters, editorBase }: RecentChaptersCardProps) {
  const tr = useT();
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex items-center justify-between">
        <h3 className="text-[13.5px] font-medium text-ink">{tr("最近章节")}</h3>
        <span className="text-[11px] text-ink-3">{tr("按最近编辑排序")}</span>
      </div>
      {chapters.length === 0 ? (
        <p className="mt-4 rounded-md border border-dashed border-line px-3 py-6 text-center text-[12px] text-ink-3">
          {tr("还没有章节，去编辑器写第一章吧。")}
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-line/70">
          {chapters.map(({ chapter, volumeTitle }) => (
            <li key={chapter.id}>
              <Link
                href={`${editorBase}?chapterId=${chapter.id}`}
                className="group flex items-center gap-2.5 py-2.5 transition-colors hover:text-accent"
              >
                <span
                  aria-hidden
                  className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-surface-2 text-[10px] text-ink-3"
                >
                  {chapter.orderIndex + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] text-ink group-hover:text-accent">{chapter.title}</span>
                  <span className="mt-0.5 block truncate text-[10.5px] text-ink-3">
                    {tr("{volume} · {words} 字 · {time}", {
                      volume: volumeTitle,
                      words: formatWords(chapter.wordCount),
                      time: formatRelativeTime(chapter.updatedAt),
                    })}
                  </span>
                </span>
                <Badge tone={STATUS_TONE[chapter.status]}>{tr(CHAPTER_STATUS_LABEL[chapter.status])}</Badge>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/* ============================== 快捷入口 ============================== */

const QUICK_LINKS: { href: (id: string) => string; icon: LucideIcon; title: string; description: string }[] = [
  { href: (id) => `/editor/${id}?tab=outline`, icon: ListTree, title: "章纲", description: "全书 → 分卷 → 章节" },
  { href: (id) => `/editor/${id}?tab=codex`, icon: BookOpen, title: "设定", description: "角色、世界、伏笔" },
  { href: (id) => `/editor/${id}?tab=archives`, icon: Archive, title: "档案", description: "五块档案与冲突" },
  { href: (id) => `/editor/${id}?tab=relations&universe=1`, icon: Globe, title: "宇宙与资产", description: "共享宇宙、地图、道具与情绪板" },
  { href: (id) => `/editor/${id}?tab=relations&review=1`, icon: ShieldCheck, title: "审阅与试读", description: "吃书体检、本地存证与试读批注" },
  { href: (id) => `/editor/${id}?tab=relations&sandbox=1`, icon: FlaskConical, title: "剧情沙盘", description: "推演分支、编剧圆桌与双文风竞技场" },
  { href: (id) => `/editor/${id}`, icon: ScrollText, title: "写作", description: "三栏编辑器" },
];

export function QuickLinks({ novelId }: { novelId: string }) {
  const tr = useT();
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
      {QUICK_LINKS.map(({ href, icon: Icon, title, description }) => (
        <Link
          key={title}
          href={href(novelId)}
          // 7 张卡为奇数：窄屏让最后一张跨两列，消灭孤儿半行；sm 起恢复单列宽
          className="group rounded-lg border border-line bg-surface p-3 shadow-xs transition-all duration-200 last:col-span-2 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-card sm:p-3.5 sm:last:col-span-1"
        >
          <span className="flex items-center justify-between">
            <span className="flex size-7 items-center justify-center rounded-sm bg-surface-2 text-ink-2 transition-colors group-hover:bg-accent-soft group-hover:text-accent">
              <Icon className="size-3.5" aria-hidden />
            </span>
            <ArrowRight className="size-3.5 text-ink-3 transition-transform group-hover:translate-x-0.5 group-hover:text-accent" aria-hidden />
          </span>
          <span className="mt-2.5 block text-[12.5px] font-medium text-ink">{tr(title)}</span>
          <span className="mt-0.5 block text-[10.5px] text-ink-3">{tr(description)}</span>
        </Link>
      ))}
    </div>
  );
}
