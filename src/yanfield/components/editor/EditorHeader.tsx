"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  History,
  Maximize2,
  Minimize2,
  Moon,
  PanelLeft,
  Settings2,
  Sparkles,
  Sun,
  Wrench,
} from "lucide-react";
import { Dropdown, IconButton, Tooltip, type DropdownItem } from "@/components/ui/kit";
import { openSettingsDialog } from "@/components/settings/open";
import { openSparkInbox } from "@/components/spark/open";
import { cn } from "@/lib/ui/cn";
import type { Novel } from "@/lib/types";
import type { SaveState } from "@/lib/editor/types";
import { SaveIndicator } from "./SaveIndicator";
import { SaveButton } from "./SaveButton";
import { useT } from "@/lib/i18n";

export type EditorTheme = "light" | "dark";

interface EditorHeaderProps {
  novelId: string;
  novel: Novel | null;
  volumeTitle: string | null;
  /** 实时草稿标题（未保存也即时反映） */
  title: string;
  saveState: SaveState;
  lastSavedAt: string | null;
  immersive: boolean;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  theme: EditorTheme;
  onBack: () => void;
  onOverview: () => void;
  onSave: () => void;
  canSave: boolean;
  onOpenHistory?: () => void;
  /** 返回按钮的去向，例如「返回概览」 */
  backLabel?: string;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onToggleImmersive: () => void;
  onToggleTheme: () => void;
  onOpenWritingTools?: () => void;
  /** 当前章在全书的顺序（从 1 开始），null 表示未知/无章节 */
  chapterPosition?: number | null;
  chapterTotal?: number;
  /** 相邻章标题，用于按钮 Tooltip */
  prevChapterTitle?: string | null;
  nextChapterTitle?: string | null;
  /** 相邻章导航；到头（或章节顺序未知）时不传，按钮禁用 */
  onPrevChapter?: () => void;
  onNextChapter?: () => void;
}

/** 编辑器顶栏：返回上一级、作品名、面包屑、保存状态、主题、沉浸、AI */
export function EditorHeader({
  novelId,
  novel,
  volumeTitle,
  title,
  saveState,
  lastSavedAt,
  immersive,
  leftCollapsed,
  rightCollapsed,
  theme,
  onBack,
  onOverview,
  onSave,
  canSave,
  onOpenHistory,
  backLabel,
  onToggleLeft,
  onToggleRight,
  onToggleImmersive,
  onToggleTheme,
  onOpenWritingTools,
  chapterPosition = null,
  chapterTotal = 0,
  prevChapterTitle = null,
  nextChapterTitle = null,
  onPrevChapter,
  onNextChapter,
}: EditorHeaderProps) {
  const tr = useT();
  const backText = tr(backLabel ?? "返回概览");
  const moreItems: DropdownItem[] = [
    ...(onOpenWritingTools ? [{ label: tr("写作工具"), icon: <Wrench className="size-3.5" />, onSelect: onOpenWritingTools }] : []),
    { label: tr("切换主题"), icon: theme === "dark" ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />, onSelect: onToggleTheme },
    ...(onOpenHistory ? [{ label: tr("章节版本历史"), icon: <History className="size-3.5" />, onSelect: onOpenHistory }] : []),
    { label: tr("作品概览"), icon: <BookOpen className="size-3.5" />, onSelect: onOverview },
    { label: tr("闪念收件箱"), icon: <Sparkles className="size-3.5" />, onSelect: () => openSparkInbox({ novelId, chapterId: undefined }) },
    { separator: true },
    { label: tr("设置"), icon: <Settings2 className="size-3.5" />, onSelect: () => openSettingsDialog() },
  ];

  return (
    <header
      className="@container/editor-header yf-editor-header flex h-12 shrink-0 items-center gap-1.5 border-b border-line bg-surface/85 px-2 backdrop-blur"
      style={{
        height: "calc(3rem + var(--yf-top-pad, env(safe-area-inset-top, 0px)))",
        paddingTop: "var(--yf-top-pad, env(safe-area-inset-top, 0px))",
      }}
    >
      <Tooltip label={backText}>
        <IconButton label={backText} onClick={onBack}>
          <ArrowLeft className="size-4" />
        </IconButton>
      </Tooltip>

      {/* 左栏开关：窄屏收敛掉（改由「点章节名」打开目录），只留宽屏 */}
      <span className="hidden md:inline-flex">
        <Tooltip label={leftCollapsed ? tr("打开目录 (Alt+1)") : tr("收起目录 (Alt+1)")}>
          <IconButton label={tr("切换目录栏")} active={!leftCollapsed} onClick={onToggleLeft}>
            <PanelLeft className="size-4" />
          </IconButton>
        </Tooltip>
      </span>

      {/* 面包屑：作品 › 卷 › 章（移动端只留作品 › 章，避免挤成一条缝） */}
      <div className="flex min-w-0 flex-1 items-center gap-1 text-[12px]">
        <Link
          href={`/novel/${novelId}`}
          onNavigate={(event) => {
            event.preventDefault();
            onOverview();
          }}
          className="hidden min-w-0 max-w-[150px] truncate font-medium text-ink transition-colors duration-150 hover:text-accent motion-reduce:transition-none md:inline"
          title={novel?.title ?? tr("未命名作品")}
        >
          {novel?.title ?? tr("未命名作品")}
        </Link>
        {volumeTitle ? (
          <>
            <ChevronRight className="hidden size-3 shrink-0 text-ink-4 @min-[760px]/editor-header:block" aria-hidden />
            <span className="hidden max-w-[110px] truncate text-ink-3 @min-[760px]/editor-header:block" title={volumeTitle}>
              {volumeTitle}
            </span>
          </>
        ) : null}
        <ChevronRight className="hidden size-3 shrink-0 text-ink-4 md:block" aria-hidden />
        {/* 窄屏顶栏只留这一颗可点标题：点它直接展开章节目录（书名/卷/分隔符窄屏隐藏） */}
        <button
          type="button"
          onClick={onToggleLeft}
          aria-label={tr("打开章节目录")}
          className="max-w-[200px] truncate text-left text-ink-2 md:pointer-events-none md:cursor-default"
          title={title || tr("未命名章节")}
        >
          {title || tr("未命名章节")}
        </button>
      </div>

      {/* 上下章导航：顺序未知（如新建/移出）时不展示 */}
      {chapterPosition != null && chapterTotal > 0 ? (
        <div className="hidden shrink-0 items-center gap-0.5 @min-[760px]/editor-header:flex">
          <Tooltip label={prevChapterTitle ? tr("上一章：{title}", { title: prevChapterTitle }) : tr("上一章")}>
            <IconButton
              label={tr("上一章")}
              onClick={onPrevChapter}
              disabled={!onPrevChapter}
              className="disabled:pointer-events-none disabled:opacity-35"
            >
              <ChevronLeft className="size-4" />
            </IconButton>
          </Tooltip>
          <span
            className="select-none px-1 text-[11.5px] tabular-nums text-ink-3"
            title={tr("第 {n} / {total} 章", { n: chapterPosition, total: chapterTotal })}
          >
            {tr("第 {n} / {total} 章", { n: chapterPosition, total: chapterTotal })}
          </span>
          <Tooltip label={nextChapterTitle ? tr("下一章：{title}", { title: nextChapterTitle }) : tr("下一章")}>
            <IconButton
              label={tr("下一章")}
              onClick={onNextChapter}
              disabled={!onNextChapter}
              className="disabled:pointer-events-none disabled:opacity-35"
            >
              <ChevronRight className="size-4" />
            </IconButton>
          </Tooltip>
        </div>
      ) : null}

      <div className="ml-auto flex shrink-0 items-center gap-1">
        <SaveIndicator state={saveState} lastSavedAt={lastSavedAt} className="mr-1 hidden @min-[640px]/editor-header:inline-flex" />
        {/* 窄屏去掉保存大按钮：正文是自动保存，顶栏只留轻状态 */}
        <span className="hidden md:inline-flex">
          <SaveButton onSave={onSave} saving={saveState === "saving"} disabled={!canSave} />
        </span>

        <Tooltip label={tr("更多")}>
            <Dropdown
              align="end"
              width={180}
              items={moreItems}
              trigger={
                <IconButton label={tr("更多操作")}>
                  <Ellipsis className="size-4" />
                </IconButton>
              }
            />
        </Tooltip>
        <Tooltip label={immersive ? tr("退出沉浸模式 (Esc)") : tr("沉浸模式")}>
          <span className="hidden @min-[640px]/editor-header:inline-flex">
            <IconButton label={tr("沉浸模式")} active={immersive} onClick={onToggleImmersive}>
              {immersive ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
            </IconButton>
          </span>
        </Tooltip>
        {/* 窄屏把主题与写作工具收进 ⋯，顶栏只剩：返回 / 章节名 / AI / ⋯ */}
        <span className="hidden md:inline-flex">
          <Tooltip label={tr("切换深浅主题")}>
            <IconButton label={tr("切换主题")} onClick={onToggleTheme}>
              {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </IconButton>
          </Tooltip>
        </span>
        <span className="hidden md:inline-flex">
          <Tooltip label={tr("写作工具")}>
            <IconButton label={tr("写作工具")} onClick={onOpenWritingTools}>
              <Wrench className="size-4" />
            </IconButton>
          </Tooltip>
        </span>
        <Tooltip label={tr("AI 面板 (Alt+J)")}>
          <IconButton
            label={tr("AI 面板")}
            active={!rightCollapsed}
            onClick={onToggleRight}
            className={cn(!rightCollapsed && "text-accent")}
          >
            <Sparkles className="size-4" />
          </IconButton>
        </Tooltip>
      </div>
    </header>
  );
}
