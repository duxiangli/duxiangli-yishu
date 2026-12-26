"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { BookOpen, Download, MoreHorizontal, PenLine, SquarePen, Trash2 } from "lucide-react";
import { Dropdown, IconButton, useToast, type DropdownItem } from "@/components/ui/kit";
import { formatRelativeTime, formatWords } from "@/lib/ui/cn";
import { resolveCoverStyle } from "@/lib/cover";
import { useMediaQuery } from "@/lib/ui/hooks";
import { NOVEL_STATUS_LABEL } from "@/lib/types";
import { useT } from "@/lib/i18n";
import { downloadNovelEpub, downloadNovelExport } from "./utils";
import { editorHref, type NovelListItem } from "./types";

export type NovelCardProps = {
  /** 请求编辑作品信息；不传时菜单里不出现这一项。 */
  readonly onEdit?: (novel: NovelListItem) => void;
  /** 请求删除作品（页面负责二次确认）。 */
  readonly onDelete: (novel: NovelListItem) => void;
  /** 要展示的作品。 */
  readonly novel: NovelListItem;
};

type Translate = ReturnType<typeof useT>;

/** 菜单宽度：窄屏行卡与宽屏卡共用一个尺寸，避免两套断点。 */
const MENU_WIDTH = 196;

/** 封面左上角的胶囊：半透明底 + 轻微模糊，保证在任何渐变上都读得清。 */
const CHIP = "rounded-full bg-black/25 px-2 py-0.5 text-[10.5px] tracking-wide backdrop-blur-sm";

function CardMenu({
  novel,
  width,
  exporting,
  onEdit,
  onDelete,
  onExportEpub,
  tr,
}: {
  novel: NovelListItem;
  width: number;
  exporting: boolean;
  onEdit?: (novel: NovelListItem) => void;
  onDelete: (novel: NovelListItem) => void;
  onExportEpub: () => void;
  tr: Translate;
}) {
  const router = useRouter();
  const downloadGlyph = <Download className="size-3.5" />;

  const resumeItem: DropdownItem = {
    label: tr("继续写作"),
    icon: <PenLine className="size-3.5" />,
    hint: novel.lastChapterId ? tr("最近一章") : undefined,
    onSelect: () => router.push(editorHref(novel.id, novel.lastChapterId)),
  };

  const editItems: DropdownItem[] = onEdit
    ? [{ label: tr("编辑信息"), icon: <SquarePen className="size-3.5" />, onSelect: () => onEdit(novel) }]
    : [];

  const overviewItem: DropdownItem = {
    label: tr("作品概览"),
    icon: <BookOpen className="size-3.5" />,
    onSelect: () => { window.location.assign(`/novel/${novel.id}`); },
  };

  const markdownItem: DropdownItem = {
    label: tr("导出 Markdown"),
    icon: downloadGlyph,
    onSelect: () => downloadNovelExport(novel.id),
  };

  const epubItem: DropdownItem = {
    label: tr("导出 EPUB"),
    icon: downloadGlyph,
    disabled: exporting,
    onSelect: onExportEpub,
  };

  const removeItem: DropdownItem = {
    label: tr("删除作品"),
    icon: <Trash2 className="size-3.5" />,
    danger: true,
    onSelect: () => onDelete(novel),
  };

  const items: DropdownItem[] = [
    resumeItem,
    ...editItems,
    overviewItem,
    markdownItem,
    epubItem,
    { separator: true },
    removeItem,
  ];

  return (
    <Dropdown
      width={width}
      items={items}
      trigger={
        <IconButton
          size="sm"
          label={tr("更多操作")}
          className="bg-surface/90 text-ink-2 shadow-xs backdrop-blur hover:bg-surface"
        >
          <MoreHorizontal className="size-4" />
        </IconButton>
      }
    />
  );
}

/**
 * 书架作品卡片。
 *
 * 宽屏是「封面封条 + 信息区」两段式竖卡：封面给身份，信息区给进度与字数；
 * 窄屏退化成单行横卡，整行点按直达上次写到的章节。
 */
export function NovelCard({ onEdit, onDelete, novel }: NovelCardProps) {
  const tr = useT();
  const { toast } = useToast();
  const compact = useMediaQuery("(max-width: 767px)");
  const [epubBusy, setEpubBusy] = React.useState(false);

  const palette = resolveCoverStyle(novel.coverKey);
  const band = `linear-gradient(155deg, ${palette.from}, ${palette.to})`;

  const volumes = novel.volumeCount ?? 0;
  const chapters = novel.chapterCount ?? 0;
  const words = novel.wordCount ?? 0;
  const goal = novel.wordGoal > 0 ? novel.wordGoal : 0;
  const ratio = goal > 0 ? Math.min(100, Math.round((words / goal) * 100)) : 0;

  const exportEpub = async () => {
    if (epubBusy) return;
    setEpubBusy(true);
    try {
      await downloadNovelEpub(novel.id);
      toast({ title: tr("EPUB 已导出"), tone: "success" });
    } catch (cause) {
      const reason = cause instanceof Error ? tr(cause.message) : tr("导出失败，请稍后重试。");
      toast({ title: tr("EPUB 导出失败"), description: reason, tone: "error" });
    } finally {
      setEpubBusy(false);
    }
  };

  const menu = (
    <CardMenu
      novel={novel}
      width={MENU_WIDTH}
      exporting={epubBusy}
      onEdit={onEdit}
      onDelete={onDelete}
      onExportEpub={() => { void exportEpub(); }}
      tr={tr}
    />
  );

  // 窄屏横向行卡：书名只出现一次，整行点按直达上次写到的章节
  if (compact) {
    const facts = [
      tr("{count} 章", { count: chapters }),
      tr("{words} 字", { words: formatWords(words) }),
      formatRelativeTime(novel.updatedAt),
    ].filter(Boolean);

    return (
      <article className="yf-novel-row flex items-center gap-3 rounded-2xl border border-line bg-surface px-3 py-2.5">
        <Link
          href={editorHref(novel.id, novel.lastChapterId)}
          aria-label={tr("继续写作：《{title}》", { title: novel.title })}
          className="flex min-w-0 flex-1 items-center gap-3"
        >
          <span
            aria-hidden="true"
            className="h-12 w-9 shrink-0 rounded-md ring-1 ring-black/5"
            style={{ backgroundImage: band }}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-serif text-[15px] leading-6 text-ink" data-yf-novel-title>
              {novel.title}
            </span>
            <span className="mt-0.5 block truncate text-[11px] leading-4 text-ink-3">{facts.join(" · ")}</span>
          </span>
        </Link>
        <div className="shrink-0">{menu}</div>
      </article>
    );
  }

  return (
    <article className="group relative flex flex-col overflow-hidden rounded-2xl border border-line bg-surface transition-[transform,border-color,box-shadow] duration-200 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-card">
      <Link
        href={`/novel/${novel.id}`}
        className="relative block aspect-[3/4] overflow-hidden"
        style={{ backgroundImage: band, color: palette.ink }}
      >
        <div className="flex h-full flex-col justify-between gap-2 p-3.5">
          <div className="flex flex-wrap items-center gap-1.5 pr-7">
            <span className={CHIP}>{tr(NOVEL_STATUS_LABEL[novel.status])}</span>
            <span className={CHIP}>{tr(novel.genre)}</span>
          </div>
          <div>
            <h3 className="line-clamp-3 font-serif text-[19px] leading-snug tracking-wide">{novel.title}</h3>
            {novel.subtitle ? (
              <p className="mt-1 line-clamp-2 text-[12px] leading-5 opacity-80">{novel.subtitle}</p>
            ) : null}
          </div>
        </div>
      </Link>

      <div className="absolute right-2.5 top-2.5 z-10">{menu}</div>

      <div className="flex flex-1 flex-col gap-2 p-3">
        <Link
          href={`/novel/${novel.id}`}
          className="truncate text-[14px] font-medium text-ink transition-colors duration-150 hover:text-accent"
        >
          {novel.title}
        </Link>
        {novel.synopsis ? (
          <p className="line-clamp-2 text-[11.5px] leading-4 text-ink-3">{novel.synopsis}</p>
        ) : null}

        <div className="mt-auto space-y-2 pt-1">
          <div
            role="progressbar"
            aria-label={tr("字数进度")}
            aria-valuenow={ratio}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-1 w-full overflow-hidden rounded-full bg-surface-2"
          >
            <div
              className="h-full rounded-full bg-accent transition-all duration-300"
              style={{ width: `${ratio}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[10.5px] text-ink-3">
            <span>{tr("{volumes} 卷 · {chapters} 章", { volumes, chapters })}</span>
            <span>{tr("{words} 字", { words: formatWords(words) })}</span>
          </div>
        </div>
      </div>
    </article>
  );
}
