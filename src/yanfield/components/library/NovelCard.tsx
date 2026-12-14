"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BookOpen, Download, Ellipsis, Pencil, PenLine, Trash } from "lucide-react";
import { InkstoneMark } from "@/components/brand/InkstoneMark";
import { Dropdown, IconButton, useToast } from "@/components/ui/kit";
import { resolveCoverStyle } from "@/lib/cover";
import { NOVEL_STATUS_LABEL } from "@/lib/types";
import { formatRelativeTime, formatWords } from "@/lib/ui/cn";
import { useMediaQuery } from "@/lib/ui/hooks";
import { useT } from "@/lib/i18n";
import { downloadNovelEpub, downloadNovelExport } from "./utils";
import { editorHref, type NovelListItem } from "./types";

export interface NovelCardProps {
  novel: NovelListItem;
  onDelete: (novel: NovelListItem) => void;
  onEdit?: (novel: NovelListItem) => void;
}

/** 书架作品卡片：宽屏封面网格；窄屏（手机）横向清爽行，点整行直接进上次写的章节。 */
export function NovelCard({ novel, onDelete, onEdit }: NovelCardProps) {
  const router = useRouter();
  const tr = useT();
  const { toast } = useToast();
  const narrow = useMediaQuery("(max-width: 767px)");
  const [exportingEpub, setExportingEpub] = React.useState(false);
  const cover = resolveCoverStyle(novel.coverKey);
  const exportEpub = async () => {
    if (exportingEpub) return;
    setExportingEpub(true);
    try {
      await downloadNovelEpub(novel.id);
      toast({ title: tr("EPUB 已导出"), tone: "success" });
    } catch (cause) {
      toast({ title: tr("EPUB 导出失败"), description: cause instanceof Error ? tr(cause.message) : tr("导出失败，请稍后重试。"), tone: "error" });
    } finally {
      setExportingEpub(false);
    }
  };
  const meta = (
    <>
      {tr("{volumes} 卷 · {chapters} 章", { volumes: novel.volumeCount ?? 0, chapters: novel.chapterCount ?? 0 })}
    </>
  );

  const menu = (width: number) => (
    <Dropdown
      width={width}
      trigger={
        <IconButton label={tr("更多操作")} size="sm" className="bg-surface/85 text-ink-2 backdrop-blur hover:bg-surface">
          <Ellipsis className="size-4" />
        </IconButton>
      }
      items={[
        {
          label: tr("继续写作"),
          icon: <PenLine className="size-3.5" />,
          onSelect: () => {
            router.push(editorHref(novel.id, novel.lastChapterId));
          },
          hint: novel.lastChapterId ? tr("最近一章") : undefined,
        },
        ...(onEdit
          ? [
              {
                label: tr("编辑信息"),
                icon: <Pencil className="size-3.5" />,
                onSelect: () => onEdit(novel),
              },
            ]
          : []),
        {
          label: tr("作品概览"),
          icon: <BookOpen className="size-3.5" />,
          onSelect: () => {
            window.location.href = `/novel/${novel.id}`;
          },
        },
        {
          label: tr("导出 Markdown"),
          icon: <Download className="size-3.5" />,
          onSelect: () => downloadNovelExport(novel.id),
        },
        {
          label: tr("导出 EPUB"),
          icon: <Download className="size-3.5" />,
          disabled: exportingEpub,
          onSelect: () => { void exportEpub() },
        },
        { separator: true },
        {
          label: tr("删除作品"),
          icon: <Trash className="size-3.5" />,
          danger: true,
          onSelect: () => onDelete(novel),
        },
      ]}
    />
  );

  // 窄屏：横向行卡。书名只出现一次，无简介时不占位，整行点击直达上次写的章节。
  if (narrow) {
    const stats = [
      tr("{count} 章", { count: novel.chapterCount ?? 0 }),
      tr("{words} 字", { words: formatWords(novel.wordCount ?? 0) }),
      formatRelativeTime(novel.updatedAt),
    ].filter(Boolean);
    return (
      <article className="yf-novel-row flex items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
        <Link
          href={editorHref(novel.id, novel.lastChapterId)}
          className="flex min-w-0 flex-1 items-center gap-3"
          aria-label={tr("继续写作：《{title}》", { title: novel.title })}
        >
          <span
            aria-hidden
            className="h-11 w-[22px] shrink-0 rounded-[3px] ring-1 ring-black/5"
            style={{ backgroundImage: `linear-gradient(160deg, ${cover.from}, ${cover.to})` }}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-serif text-[15px] leading-6 text-ink" data-yf-novel-title>
              {novel.title}
            </span>
            <span className="mt-0.5 flex items-center gap-1.5 overflow-hidden text-[11px] leading-4 text-ink-3">
              {stats.map((item, index) => (
                <React.Fragment key={item}>
                  {index > 0 ? <span aria-hidden className="text-ink-4">·</span> : null}
                  <span className="shrink-0 whitespace-nowrap">{item}</span>
                </React.Fragment>
              ))}
            </span>
          </span>
        </Link>
        <div className="shrink-0">{menu(188)}</div>
      </article>
    );
  }

  return (
    <article className="group relative flex flex-col rounded-lg border border-line bg-surface p-2.5 shadow-xs transition-all duration-200 hover:-translate-y-1 hover:border-line-strong hover:shadow-float">
      <Link href={`/novel/${novel.id}`} className="block overflow-hidden rounded-md">
        <div
          className="relative aspect-[4/5] overflow-hidden rounded-md transition-transform duration-300 group-hover:scale-[1.015]"
          style={{
            backgroundImage: `linear-gradient(145deg, ${cover.from}, ${cover.to})`,
            color: cover.ink,
          }}
        >
          <div className="relative flex h-full flex-col p-3.5">
            <div className="flex items-center justify-between gap-2 pr-8 text-[11px] tracking-[0.14em] opacity-75">
              <span className="inline-flex min-w-0 items-center gap-1.5" title={tr("易书")}>
                <InkstoneMark className="size-4 shrink-0 rounded-[4px]" />
              </span>
              <span className="shrink-0 tracking-[0.05em]">{tr(NOVEL_STATUS_LABEL[novel.status])}</span>
            </div>
            <h3 className="mt-3 line-clamp-4 font-serif text-[20px] leading-snug tracking-wide">
              {novel.title}
            </h3>
            {novel.subtitle ? (
              <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-5 opacity-80">{novel.subtitle}</p>
            ) : null}
            <div className="mt-auto flex flex-col items-start gap-1 pt-2 text-[12px] opacity-85">
              <span className="whitespace-nowrap rounded-full border border-current px-1.5 py-0.5">{tr(novel.genre)}</span>
              <span className="whitespace-nowrap text-[11px]">{meta}</span>
            </div>
          </div>
        </div>
      </Link>

      <div className="absolute right-6 top-6 z-10">{menu(188)}</div>

      <div className="flex flex-1 flex-col px-0.5 pt-2.5">
        <Link href={`/novel/${novel.id}`} className="truncate text-[13.5px] font-medium text-ink transition-colors hover:text-accent">
          {novel.title}
        </Link>
        {novel.synopsis ? (
          <p className="mt-1 line-clamp-2 text-[11.5px] leading-4 text-ink-3">{novel.synopsis}</p>
        ) : null}
        <div className="mt-auto flex items-center justify-between border-t border-line/70 pt-2 text-[10.5px] text-ink-3">
          <span className="inline-flex items-center gap-1">
            <PenLine className="size-3" aria-hidden />
            {tr("{words} 字", { words: formatWords(novel.wordCount ?? 0) })}
          </span>
          <span>{novel.updatedAt ? formatRelativeTime(novel.updatedAt) : "—"}</span>
        </div>
      </div>
    </article>
  );
}
