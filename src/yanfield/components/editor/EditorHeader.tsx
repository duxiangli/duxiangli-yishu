"use client";

import type { MouseEvent, ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, BookOpen, ChevronLeft, ChevronRight, Ellipsis, History, Maximize2, Minimize2, Moon, PanelLeft, Settings2, Sparkles, Sun, Wrench } from "lucide-react";

import { Dropdown, IconButton, Tooltip, type DropdownItem } from "@/components/ui/kit";
import { openSettingsDialog } from "@/components/settings/open";
import { openSparkInbox } from "@/components/spark/open";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import type { Novel } from "@/lib/types";
import type { SaveState } from "@/lib/editor/types";
import { SaveButton } from "./SaveButton";
import { SaveIndicator } from "./SaveIndicator";

export type EditorTheme = "light" | "dark";

interface EditorHeaderProps {
  readonly novelId: string;
  readonly novel: Novel | null;
  readonly volumeTitle: string | null;
  readonly title: string;
  readonly saveState: SaveState;
  readonly lastSavedAt: string | null;
  readonly immersive: boolean;
  readonly leftCollapsed: boolean;
  readonly rightCollapsed: boolean;
  readonly theme: EditorTheme;
  readonly onBack: () => void;
  readonly onOverview: () => void;
  readonly onSave: () => void;
  readonly canSave: boolean;
  readonly onOpenHistory?: () => void;
  readonly backLabel?: string;
  readonly onToggleLeft: () => void;
  readonly onToggleRight: () => void;
  readonly onToggleImmersive: () => void;
  readonly onToggleTheme: () => void;
  readonly onOpenWritingTools?: () => void;
  readonly chapterPosition?: number | null;
  readonly chapterTotal?: number;
  readonly prevChapterTitle?: string | null;
  readonly nextChapterTitle?: string | null;
  readonly onPrevChapter?: () => void;
  readonly onNextChapter?: () => void;
}

const SHELL_CLASS = "@container/editor-header yf-editor-header flex h-12 shrink-0 items-center gap-1.5 border-b border-line bg-surface/85 px-2 backdrop-blur";
const NAV_DISABLED = "disabled:pointer-events-none disabled:opacity-35";
const CRUMB_CLASS = "hidden min-w-0 max-w-[150px] truncate font-medium text-ink transition-colors duration-150 hover:text-accent motion-reduce:transition-none md:inline";

function HeaderIconButton({
  tip,
  label,
  wrapperClass,
  glyph,
  active,
  disabled,
  onClick,
  className,
}: {
  tip: string;
  label: string;
  wrapperClass?: string;
  glyph: ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  className?: string;
}) {
  const control = (
    <Tooltip label={tip}>
      <IconButton label={label} active={active} disabled={disabled} onClick={onClick} className={className}>
        {glyph}
      </IconButton>
    </Tooltip>
  );
  if (!wrapperClass) return control;
  return <span className={wrapperClass}>{control}</span>;
}

function BreadcrumbTrail({
  novelId,
  novelTitle,
  volumeTitle,
  chapterTitle,
  onOverview,
  onToggleLeft,
}: {
  novelId: string;
  novelTitle: string;
  volumeTitle: string | null;
  chapterTitle: string;
  onOverview: () => void;
  onToggleLeft: () => void;
}) {
  const tr = useT();
  const goOverview = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    onOverview();
  };
  const chapterCaption = chapterTitle || tr("未命名章节");
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1 text-[12px]">
      <Link
        href={`/novel/${novelId}`}
        onNavigate={goOverview}
        className={CRUMB_CLASS}
        title={novelTitle}
      >
        {novelTitle}
      </Link>
      {volumeTitle ? (
        <>
          <ChevronRight
            aria-hidden
            className="hidden size-3 shrink-0 text-ink-4 @min-[760px]/editor-header:block"
          />
          <span
            title={volumeTitle}
            className="hidden max-w-[110px] truncate text-ink-3 @min-[760px]/editor-header:block"
          >
            {volumeTitle}
          </span>
        </>
      ) : null}
      <ChevronRight aria-hidden className="hidden size-3 shrink-0 text-ink-4 md:block" />
      <button
        type="button"
        onClick={onToggleLeft}
        aria-label={tr("打开章节目录")}
        title={chapterCaption}
        className="max-w-[200px] truncate text-left text-ink-2 md:pointer-events-none md:cursor-default"
      >
        {chapterCaption}
      </button>
    </div>
  );
}

function ChapterStepper({
  position,
  total,
  previousTitle,
  nextTitle,
  onPrevious,
  onNext,
}: {
  position: number;
  total: number;
  previousTitle: string | null;
  nextTitle: string | null;
  onPrevious?: () => void;
  onNext?: () => void;
}) {
  const tr = useT();
  const counterText = tr("第 {n} / {total} 章", { n: position, total });
  return (
    <div className="hidden shrink-0 items-center gap-0.5 @min-[760px]/editor-header:flex">
      <Tooltip label={previousTitle ? tr("上一章：{title}", { title: previousTitle }) : tr("上一章")}>
        <IconButton label={tr("上一章")} onClick={onPrevious} disabled={!onPrevious} className={NAV_DISABLED}>
          <ChevronLeft className="size-4" />
        </IconButton>
      </Tooltip>
      <span title={counterText} className="select-none px-1 text-[11.5px] tabular-nums text-ink-3">
        {counterText}
      </span>
      <Tooltip label={nextTitle ? tr("下一章：{title}", { title: nextTitle }) : tr("下一章")}>
        <IconButton label={tr("下一章")} onClick={onNext} disabled={!onNext} className={NAV_DISABLED}>
          <ChevronRight className="size-4" />
        </IconButton>
      </Tooltip>
    </div>
  );
}

/** 编辑器顶栏：返回上一级、作品名、面包屑、保存状态、主题、沉浸、AI */
export function EditorHeader(props: EditorHeaderProps) {
  const tr = useT();
  const {
    novelId, novel, volumeTitle, title, saveState, lastSavedAt,
    immersive, leftCollapsed, rightCollapsed, theme,
    onBack, onOverview, onSave, canSave, onOpenHistory, backLabel,
    onToggleLeft, onToggleRight, onToggleImmersive, onToggleTheme, onOpenWritingTools,
    chapterPosition = null, chapterTotal = 0, prevChapterTitle = null, nextChapterTitle = null,
    onPrevChapter, onNextChapter,
  } = props;

  const backCaption = tr(backLabel ?? "返回概览");
  const novelTitle = novel?.title ?? tr("未命名作品");
  const showStepper = chapterPosition != null && chapterTotal > 0;
  const moreItems: DropdownItem[] = [];
  if (onOpenWritingTools) {
    moreItems.push({ label: tr("写作工具"), icon: <Wrench className="size-3.5" />, onSelect: onOpenWritingTools });
  }
  moreItems.push({
    label: tr("切换主题"),
    icon: theme === "dark" ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />,
    onSelect: onToggleTheme,
  });
  if (onOpenHistory) {
    moreItems.push({ label: tr("章节版本历史"), icon: <History className="size-3.5" />, onSelect: onOpenHistory });
  }
  moreItems.push(
    { label: tr("作品概览"), icon: <BookOpen className="size-3.5" />, onSelect: onOverview },
    {
      label: tr("闪念收件箱"),
      icon: <Sparkles className="size-3.5" />,
      onSelect: () => openSparkInbox({ novelId, chapterId: undefined }),
    },
    { separator: true },
    { label: tr("设置"), icon: <Settings2 className="size-3.5" />, onSelect: () => openSettingsDialog() },
  );

  const headerStyle = {
    height: "calc(3rem + var(--yf-top-pad, env(safe-area-inset-top, 0px)))",
    paddingTop: "var(--yf-top-pad, env(safe-area-inset-top, 0px))",
  };
  const themeGlyph = theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />;

  return (
    <header className={SHELL_CLASS} style={headerStyle}>
      <HeaderIconButton tip={backCaption} label={backCaption} onClick={onBack} glyph={<ArrowLeft className="size-4" />} />
      {/* 左栏开关：窄屏收敛掉（改由「点章节名」打开目录），只留宽屏 */}
      <HeaderIconButton
        tip={leftCollapsed ? tr("打开目录 (Alt+1)") : tr("收起目录 (Alt+1)")}
        label={tr("切换目录栏")}
        active={!leftCollapsed}
        onClick={onToggleLeft}
        wrapperClass="hidden md:inline-flex"
        glyph={<PanelLeft className="size-4" />}
      />
      <BreadcrumbTrail
        novelId={novelId}
        novelTitle={novelTitle}
        volumeTitle={volumeTitle}
        chapterTitle={title}
        onOverview={onOverview}
        onToggleLeft={onToggleLeft}
      />
      {showStepper && (
        <ChapterStepper
          position={chapterPosition}
          total={chapterTotal}
          previousTitle={prevChapterTitle}
          nextTitle={nextChapterTitle}
          onPrevious={onPrevChapter}
          onNext={onNextChapter}
        />
      )}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <SaveIndicator
          state={saveState}
          lastSavedAt={lastSavedAt}
          className="mr-1 hidden @min-[640px]/editor-header:inline-flex"
        />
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
        <HeaderIconButton
          tip={immersive ? tr("退出沉浸模式 (Esc)") : tr("沉浸模式")}
          label={tr("沉浸模式")}
          active={immersive}
          onClick={onToggleImmersive}
          wrapperClass="hidden @min-[640px]/editor-header:inline-flex"
          glyph={immersive ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
        />
        {/* 窄屏把主题与写作工具收进 ⋯，顶栏只剩：返回 / 章节名 / AI / ⋯ */}
        <HeaderIconButton
          tip={tr("切换深浅主题")}
          label={tr("切换主题")}
          onClick={onToggleTheme}
          wrapperClass="hidden md:inline-flex"
          glyph={themeGlyph}
        />
        <HeaderIconButton
          tip={tr("写作工具")}
          label={tr("写作工具")}
          onClick={onOpenWritingTools}
          wrapperClass="hidden md:inline-flex"
          glyph={<Wrench className="size-4" />}
        />
        <HeaderIconButton
          tip={tr("AI 面板 (Alt+J)")}
          label={tr("AI 面板")}
          active={!rightCollapsed}
          onClick={onToggleRight}
          className={cn(!rightCollapsed && "text-accent")}
          glyph={<Sparkles className="size-4" />}
        />
      </div>
    </header>
  );
}
