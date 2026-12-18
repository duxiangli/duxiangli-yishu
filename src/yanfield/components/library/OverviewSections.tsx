"use client";

import * as React from "react";
import Link from "next/link";
import {
  Archive,
  ArrowRight,
  ArrowUpRight,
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
import { CHAPTER_STATUS_LABEL, type Chapter, type ChapterSummary } from "@/lib/types";
import { LinkPendingIcon } from "@/components/ui/LinkPendingIcon";
import { Badge, Card, Progress, type BadgeTone } from "@/components/ui/kit";
import { cn, formatRelativeTime, formatWords } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";

export type ChapterEntry = {
  /** 章节本体（不含正文）。 */
  readonly chapter: ChapterSummary;
  /** 所属卷标题；散章由调用方给一个兜底名。 */
  readonly volumeTitle: string;
};

export type OverviewStatsProps = {
  readonly totalWords: number;
  readonly chapterCount: number;
  readonly doneChapters: number;
  readonly volumeCount: number;
  readonly archiveCount: number;
  readonly archiveRate: number;
  readonly todayWords: number;
};

export type ContinueWritingCardProps = {
  /** 继续写作按钮的落点（已带最近章节 id 时直接进那一章）。 */
  readonly editorHref: string;
  /** 最近一次写过的章节；全书还没有章节时为 null。 */
  readonly lastChapter: ChapterEntry | null;
  readonly todayWords: number;
};

export type VolumeProgressCardProps = {
  readonly volumes: { id: string; title: string; chapters: ChapterSummary[] }[];
  readonly looseChapters: ChapterSummary[];
  readonly editorBase: string;
};

export type RecentChaptersCardProps = {
  readonly chapters: ChapterEntry[];
  readonly editorBase: string;
};

type Translate = ReturnType<typeof useT>;

/* ------------------------------------------------------------------ *
 * 共享外观常量
 * ------------------------------------------------------------------ */

/** 卡片抬头：标题在左，补充信息在右。 */
const HEAD_ROW = "flex items-center justify-between gap-3";
/** 卡片标题。 */
const HEAD_TITLE = "text-[13.5px] font-medium text-ink";
/** 抬头右侧的补充信息（排序说明等）。 */
const HEAD_META = "text-[11px] text-ink-3";
/** 等宽数字：进度、字数、章数。 */
const MONO_FIGURE = "shrink-0 font-mono text-[11px] text-ink-3";
/** 行内次要说明文字。 */
const ROW_NOTE = "truncate text-[11px] text-ink-3";
/** 空态提示框。 */
const EMPTY_BOX = "rounded-xl border border-dashed border-line px-4 py-10 text-center text-[12px] text-ink-3";
/** 悬停时整体微抬的可点卡片。 */
const LIFT_CARD =
  "group flex flex-col gap-2 rounded-2xl border border-line bg-surface p-3.5 shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-card";
/** 继续写作主按钮。 */
const CTA_CLASS =
  "inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-2xl bg-accent px-6 text-[14px] font-medium text-accent-ink shadow-card transition-colors duration-200 hover:bg-accent-hover";
/** 章节小标签：散章列表里的一条。 */
const CHIP_CLASS =
  "rounded-lg border border-line bg-surface-2 px-2 py-0.5 text-[11px] text-ink-3 transition-colors hover:border-line-strong hover:text-ink";

/** 卡片抬头：标题在左，可选的补充信息在右。 */
function CardHead({ title, meta }: { title: string; meta?: React.ReactNode }) {
  return (
    <header className={HEAD_ROW}>
      <h3 className={HEAD_TITLE}>{title}</h3>
      {meta ? <span className={HEAD_META}>{meta}</span> : null}
    </header>
  );
}

/** 空态提示：虚线框里居中的一句话。 */
function EmptyNote({ children }: { children: React.ReactNode }) {
  return <p className={cn("mt-4", EMPTY_BOX)}>{children}</p>;
}

/** 章节小标签：散章太多时只铺前几个，点进去直接落到那一章。 */
function ChapterChip({ href, title }: { href: string; title: string }) {
  return (
    <Link href={href} className={CHIP_CLASS}>
      {title}
    </Link>
  );
}

/* ------------------------------------------------------------------ *
 * KPI 指标条
 * ------------------------------------------------------------------ */

type Tone = "accent" | "jade" | "gold";

/** 指标图标的底色与前景色，按语义分三档。 */
function toneClass(tone: Tone): string {
  if (tone === "jade") return "bg-jade-soft text-jade";
  if (tone === "gold") return "bg-gold-soft text-gold";
  return "bg-accent-soft text-accent";
}

/** 图标方块：不给 tone 时用中性色，悬停整组时转强调色。 */
function IconTile({ Icon, tone }: { Icon: LucideIcon; tone?: Tone }) {
  const palette = tone
    ? toneClass(tone)
    : "bg-surface-2 text-ink-2 transition-colors group-hover:bg-accent-soft group-hover:text-accent";
  return (
    <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-xl", palette)}>
      <Icon className="size-4" aria-hidden />
    </span>
  );
}

interface Tile {
  id: string;
  Icon: LucideIcon;
  tone: Tone;
  title: string;
  figure: string;
  unit?: string;
  note: string;
}

function buildTiles(p: OverviewStatsProps, tr: Translate): ReadonlyArray<Tile> {
  const doneRate =
    p.chapterCount > 0
      ? tr("{percent}% 完稿率", { percent: Math.round((p.doneChapters / p.chapterCount) * 100) })
      : tr("还没有章节");

  return [
    {
      id: "words",
      Icon: PenLine,
      tone: "accent",
      title: tr("总字数"),
      figure: formatWords(p.totalWords),
      unit: tr("字", { count: p.totalWords }),
      note: p.todayWords > 0 ? tr("今日 +{words}", { words: formatWords(p.todayWords) }) : tr("今天还没动笔"),
    },
    {
      id: "chapters",
      Icon: Layers,
      tone: "jade",
      title: tr("章节数"),
      figure: String(p.chapterCount),
      unit: tr("章", { count: p.chapterCount }),
      note: tr("{count} 卷", { count: p.volumeCount }),
    },
    {
      id: "done",
      Icon: CircleCheck,
      tone: "jade",
      title: tr("已完稿"),
      figure: String(p.doneChapters),
      unit: tr("章", { count: p.doneChapters }),
      note: doneRate,
    },
    {
      id: "archives",
      Icon: Archive,
      tone: "gold",
      title: tr("故事档案"),
      figure: `${p.archiveRate}%`,
      note: tr("{done} / {total} 章有档案", { done: p.archiveCount, total: p.chapterCount }),
    },
  ];
}

/**
 * 四格指标条。
 *
 * 每格是一张 `dl`：标题与图标一行，数字单独一行（字号最大），补充说明垫底。
 * 窄屏两列、宽屏四列，一屏之内就能看完这部作品的完成度。
 */
export function OverviewStats(props: OverviewStatsProps) {
  const tr = useT();
  const tiles = buildTiles(props, tr);

  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {tiles.map((tile) => (
        <Card key={tile.id} hover className="rounded-2xl p-4">
          <dl className="flex h-full flex-col">
            <dt className={HEAD_ROW}>
              <IconTile Icon={tile.Icon} tone={tile.tone} />
              <span className={HEAD_META}>{tile.title}</span>
            </dt>
            <dd className="mt-3 font-serif text-[26px] leading-none text-ink">
              {tile.figure}
              {tile.unit ? (
                <span className="ml-1 text-[12px] font-normal text-ink-3">{tile.unit}</span>
              ) : null}
            </dd>
            <dd className="mt-2 truncate text-[11px] text-ink-3">{tile.note}</dd>
          </dl>
        </Card>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 继续写作 Hero
 * ------------------------------------------------------------------ */

/** 概览页顶部的继续写作卡：左边交代上次写到哪，右边一个直接落笔的入口。 */
export function ContinueWritingCard({ editorHref, lastChapter, todayWords }: ContinueWritingCardProps) {
  const tr = useT();

  const headline = lastChapter ? lastChapter.chapter.title : tr("从第一章开始");
  const subline = lastChapter
    ? tr("{volume} · 上次更新 {time} · {words} 字", {
        time: formatRelativeTime(lastChapter.chapter.updatedAt),
        words: formatWords(lastChapter.chapter.wordCount),
        volume: lastChapter.volumeTitle,
      })
    : tr("还没有章节，打开编辑器写下第一句。");
  const today = todayWords > 0 ? tr(" · 今日已写 {words} 字", { words: formatWords(todayWords) }) : "";
  const ctaLabel = tr("继续写作");

  return (
    <Card className="relative overflow-hidden rounded-2xl border-accent/25 bg-accent-soft/50 p-5">
      <div
        aria-hidden
        className="pointer-events-none absolute -right-12 -top-16 size-44 rounded-full bg-accent/10 blur-3xl"
      />
      <div className="relative grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-6">
        <div className="min-w-0 space-y-1.5">
          <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-accent/80">{ctaLabel}</p>
          <h2 className="truncate font-serif text-[21px] leading-snug text-ink">{headline}</h2>
          <p className="truncate text-[11.5px] text-ink-3">
            {subline}
            {today}
          </p>
        </div>
        <Link href={editorHref} className={CTA_CLASS}>
          <LinkPendingIcon className="size-4">
            <PenLine className="size-4" aria-hidden />
          </LinkPendingIcon>
          {ctaLabel}
          <ArrowUpRight className="size-4" aria-hidden />
        </Link>
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------ *
 * 卷进度
 * ------------------------------------------------------------------ */

/** 一卷的四个汇总数字：章节总数、已定稿数、字数与完成百分比。 */
function summarizeVolume(chapters: ReadonlyArray<ChapterSummary>) {
  let finished = 0;
  let words = 0;
  for (const chapter of chapters) {
    if (chapter.status === "done") finished += 1;
    words += chapter.wordCount;
  }
  const total = chapters.length;
  return { total, finished, words, percent: total > 0 ? Math.round((finished / total) * 100) : 0 };
}

/** 卷进度卡：每卷一条进度条，卷名点进去落到该卷第一章；散章单独列在底部。 */
export function VolumeProgressCard({ volumes, looseChapters, editorBase }: VolumeProgressCardProps) {
  const tr = useT();

  return (
    <Card className="rounded-2xl p-5">
      <CardHead title={tr("卷进度")} meta={tr("{count} 卷", { count: volumes.length })} />

      {volumes.length === 0 ? (
        <EmptyNote>{tr("还没有分卷。去大纲里创建第一卷吧。")}</EmptyNote>
      ) : (
        <ul className="mt-4 space-y-4">
          {volumes.map((volume) => {
            const { total, finished, words, percent } = summarizeVolume(volume.chapters);
            const first = volume.chapters[0];
            return (
              <li key={volume.id}>
                <div className={HEAD_ROW}>
                  <Link
                    href={first ? `${editorBase}?chapterId=${first.id}` : editorBase}
                    className="truncate text-[13px] text-ink-2 transition-colors hover:text-accent"
                  >
                    {volume.title}
                  </Link>
                  <span className={MONO_FIGURE}>
                    {tr("{done}/{total} 章 · {words}", { words: formatWords(words), done: finished, total })}
                  </span>
                </div>
                <Progress
                  tone={percent === 100 ? "jade" : "accent"}
                  value={percent}
                  max={100}
                  className="mt-2 h-1.5"
                />
              </li>
            );
          })}
        </ul>
      )}

      {looseChapters.length > 0 ? (
        <section className="mt-5">
          <div className={HEAD_ROW}>
            <span className="text-[13px] text-ink-2">{tr("未分卷章节")}</span>
            <span className={MONO_FIGURE}>{tr("{count} 章", { count: looseChapters.length })}</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {looseChapters.slice(0, 8).map((chapter) => (
              <ChapterChip
                key={chapter.id}
                href={`${editorBase}?chapterId=${chapter.id}`}
                title={chapter.title}
              />
            ))}
          </div>
        </section>
      ) : null}
    </Card>
  );
}

/* ------------------------------------------------------------------ *
 * 最近章节
 * ------------------------------------------------------------------ */

/** 章节状态对应的徽标色调。 */
const STATUS_TONE: Record<Chapter["status"], BadgeTone> = {
  draft: "default",
  revising: "gold",
  done: "jade",
};

/**
 * 最近编辑的章节表。
 *
 * 用真表格排：序号列定宽、标题列自适应、状态列靠右，窄屏下也不会把标题挤没。
 */
export function RecentChaptersCard({ chapters, editorBase }: RecentChaptersCardProps) {
  const tr = useT();

  return (
    <Card className="rounded-2xl p-5">
      <CardHead title={tr("最近章节")} meta={tr("按最近编辑排序")} />

      {chapters.length === 0 ? (
        <EmptyNote>{tr("还没有章节，去编辑器写第一章吧。")}</EmptyNote>
      ) : (
        <table className="mt-3 w-full border-collapse">
          <tbody className="divide-y divide-line/60">
            {chapters.map(({ chapter, volumeTitle }) => (
              <tr key={chapter.id} className="group">
                <td className="w-9 py-2.5 pr-2 align-middle">
                  <span
                    aria-hidden
                    className="flex size-7 items-center justify-center rounded-lg bg-surface-2 text-[11px] text-ink-3"
                  >
                    {chapter.orderIndex + 1}
                  </span>
                </td>
                <td className="w-full max-w-0 py-2.5 align-middle">
                  <Link
                    href={`${editorBase}?chapterId=${chapter.id}`}
                    className="block truncate text-[13px] text-ink transition-colors group-hover:text-accent"
                  >
                    {chapter.title}
                  </Link>
                  <span className={cn("mt-0.5 block", ROW_NOTE)}>
                    {tr("{volume} · {words} 字 · {time}", {
                      time: formatRelativeTime(chapter.updatedAt),
                      words: formatWords(chapter.wordCount),
                      volume: volumeTitle,
                    })}
                  </span>
                </td>
                <td className="whitespace-nowrap py-2.5 pl-2 text-right align-middle">
                  <Badge tone={STATUS_TONE[chapter.status]}>
                    {tr(CHAPTER_STATUS_LABEL[chapter.status])}
                  </Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ *
 * 快捷入口
 * ------------------------------------------------------------------ */

interface Shortcut {
  Icon: LucideIcon;
  title: string;
  blurb: string;
  /** 给定作品 id 生成目标地址。 */
  target: (novelId: string) => string;
}

/** 作品内的七个高频入口；顺序即展示顺序，最后一项是写作本身。 */
const SHORTCUTS: ReadonlyArray<Shortcut> = [
  { Icon: ListTree, title: "章纲", blurb: "全书 → 分卷 → 章节", target: (id) => `/editor/${id}?tab=outline` },
  { Icon: BookOpen, title: "设定", blurb: "角色、世界、伏笔", target: (id) => `/editor/${id}?tab=codex` },
  { Icon: Archive, title: "档案", blurb: "五块档案与冲突", target: (id) => `/editor/${id}?tab=archives` },
  {
    Icon: Globe,
    title: "宇宙与资产",
    blurb: "共享宇宙、地图、道具与情绪板",
    target: (id) => `/editor/${id}?tab=relations&universe=1`,
  },
  {
    Icon: ShieldCheck,
    title: "审阅与试读",
    blurb: "吃书体检、本地存证与试读批注",
    target: (id) => `/editor/${id}?tab=relations&review=1`,
  },
  {
    Icon: FlaskConical,
    title: "剧情沙盘",
    blurb: "推演分支、编剧圆桌与双文风竞技场",
    target: (id) => `/editor/${id}?tab=relations&sandbox=1`,
  },
  { Icon: ScrollText, title: "写作", blurb: "三栏编辑器", target: (id) => `/editor/${id}` },
];

/** 快捷入口网格：每格一个图标、一行标题、一行说明，悬停时整体微抬。 */
export function QuickLinks({ novelId }: { readonly novelId: string }) {
  const tr = useT();

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {SHORTCUTS.map(({ Icon, title, blurb, target }) => (
        <Link key={title} href={target(novelId)} className={LIFT_CARD}>
          <span className={HEAD_ROW}>
            <IconTile Icon={Icon} />
            <ArrowRight
              className="size-4 text-ink-3 transition-transform duration-200 group-hover:translate-x-1 group-hover:text-accent"
              aria-hidden
            />
          </span>
          <span className="block text-[13px] font-medium text-ink">{tr(title)}</span>
          <span className={cn("block", ROW_NOTE)}>{tr(blurb)}</span>
        </Link>
      ))}
    </div>
  );
}
