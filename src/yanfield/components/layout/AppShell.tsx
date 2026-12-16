"use client";

/**
 * AppShell — 全站外壳：左侧极简导航栏 + 作品内二级导航 + 主题切换。
 * 页面直接用 <AppShell novelId? active>{children}</AppShell>。
 */
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { novelBackTarget } from "@/lib/app-nav";
import { GITHUB_URL } from "@/components/landing/constants";
import {
  ChevronLeft,
  CodeXml,
  Ellipsis,
  LayoutDashboard,
  Library,
  Moon,
  PenLine,
  Plus,
  Search,
  Settings,
  Sparkles,
  Sun,
} from "lucide-react";
import { cn } from "@/lib/ui/cn";
import { useApi } from "@/lib/client/api";
import type { Novel } from "@/lib/types";
import { applyTheme, getStoredTheme, resolveTheme, type ThemeMode } from "@/lib/ui/theme";
import { InkstoneMark } from "@/components/brand/InkstoneMark";
import { Dropdown, IconButton, Tooltip } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import { LinkPendingIcon } from "@/components/ui/LinkPendingIcon";
import { openSparkInbox } from "@/components/spark/open";

export type AppShellActive = "library" | "overview" | "outline" | "bible" | "archives" | "editor" | "settings";

type Translate = ReturnType<typeof useT>;

const RAIL_ITEMS = [
  { key: "library", href: "/library", label: "书架", icon: Library },
  { key: "settings", href: "/settings", label: "设置", icon: Settings },
] as const;

function novelTabs(novelId: string) {
  return [
    { key: "overview", href: `/novel/${novelId}`, label: "概览", icon: LayoutDashboard },
    { key: "editor", href: `/editor/${novelId}`, label: "写作", icon: PenLine },
  ] as const;
}

function isLibraryPath(pathname: string): boolean {
  return pathname === "/" || pathname === "/library";
}

function dispatchLibraryAction(action: "search" | "create" | "import" | "demo"): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("yanfield:library-action", { detail: action }));
}

function dispatchOpenSettings(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("yanfield:open-settings"));
}

function useThemeMode(): [ThemeMode, (mode: ThemeMode) => void, boolean] {
  const [mode, setMode] = React.useState<ThemeMode>("light");
  const [mounted, setMounted] = React.useState(false);

  React.useEffect(() => {
    const stored = getStoredTheme();
    setMode(stored);
    applyTheme(stored, false);
    setMounted(true);
  }, []);

  const update = React.useCallback((next: ThemeMode) => {
    setMode(next);
    applyTheme(next, true);
  }, []);

  return [mode, update, mounted];
}

function SideRail({
  pathname,
  resolved,
  tr,
  novelId,
  onToggleTheme,
}: {
  pathname: string;
  resolved: "light" | "dark";
  tr: Translate;
  novelId?: string;
  onToggleTheme: () => void;
}) {
  const themeLabel = resolved === "dark" ? tr("切换到宣纸主题") : tr("切换到夜航主题");
  const itemClass = (active: boolean) =>
    cn(
      "flex size-9 items-center justify-center rounded-md transition-colors duration-200",
      active ? "bg-accent-soft text-accent" : "text-ink-3 hover:bg-surface-2 hover:text-ink",
    );
  const libraryActive =
    pathname.startsWith("/library") || pathname.startsWith("/novel") || pathname.startsWith("/editor");

  return (
    <nav
      className="sticky top-0 z-30 hidden h-dvh w-14 shrink-0 flex-col items-center border-r border-line bg-surface py-4 md:flex"
      aria-label={tr("主导航")}
    >
      <Link
        href="/"
        aria-label={tr("易书首页")}
        className="mb-5 flex size-9 items-center justify-center rounded-md transition-transform duration-200 hover:scale-105"
      >
        <InkstoneMark className="size-9" />
      </Link>

      <div className="flex flex-1 flex-col items-center gap-1.5">
        {RAIL_ITEMS.map((item) => {
          const active = item.key === "library" ? libraryActive : pathname === item.href;
          const glyph = <item.icon className="size-[18px]" />;
          return (
            <Tooltip key={item.key} label={tr(item.label)} side="right">
              {item.key === "settings" ? (
                <button type="button" aria-label={tr(item.label)} onClick={dispatchOpenSettings} className={itemClass(active)}>
                  {glyph}
                </button>
              ) : (
                <Link href={item.href} aria-label={tr(item.label)} className={itemClass(active)}>
                  {glyph}
                </Link>
              )}
            </Tooltip>
          );
        })}
        <Tooltip label={tr("闪念收件箱")} side="right">
          <button
            type="button"
            aria-label={tr("闪念收件箱")}
            onClick={() => openSparkInbox({ novelId })}
            className="flex size-9 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-surface-2 hover:text-accent"
          >
            <Sparkles className="size-[18px]" />
          </button>
        </Tooltip>
      </div>

      <div className="mt-auto flex flex-col items-center gap-1.5">
        <Tooltip label={themeLabel} side="right">
          <IconButton label={tr("切换主题")} size="lg" onClick={onToggleTheme}>
            {resolved === "dark" ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
          </IconButton>
        </Tooltip>
        <Tooltip label="GitHub" side="right">
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noreferrer noopener"
            aria-label="GitHub"
            className="flex size-9 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
          >
            <CodeXml className="size-[18px]" />
          </a>
        </Tooltip>
      </div>
    </nav>
  );
}

function MobileTopBar({
  pathname,
  resolved,
  tr,
  novelId,
  onToggleTheme,
}: {
  pathname: string;
  resolved: "light" | "dark";
  tr: Translate;
  novelId?: string;
  onToggleTheme: () => void;
}) {
  const onLibrary = isLibraryPath(pathname);
  const themeLabel = resolved === "dark" ? tr("切换到宣纸主题") : tr("切换到夜航主题");
  const moreItems = [
    ...(onLibrary
      ? [
          { label: tr("导入书稿"), icon: <PenLine className="size-3.5" />, onSelect: () => dispatchLibraryAction("import") },
          { label: tr("示例作品"), icon: <Sparkles className="size-3.5" />, onSelect: () => dispatchLibraryAction("demo") },
          { separator: true as const },
        ]
      : [
          { label: tr("书架"), icon: <Library className="size-3.5" />, onSelect: () => { window.location.href = "/library"; } },
          { separator: true as const },
        ]),
    { label: tr("闪念收件箱"), icon: <Sparkles className="size-3.5" />, onSelect: () => openSparkInbox({ novelId }) },
    {
      label: themeLabel,
      icon: resolved === "dark" ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />,
      onSelect: onToggleTheme,
    },
  ];

  return (
    <div className="fixed inset-x-0 top-0 z-30 flex h-[calc(3rem_+_var(--yf-safe-top,0px))] items-center justify-between border-b border-line bg-surface px-3 pt-[var(--yf-safe-top,0px)] md:hidden">
      <Link href="/" className="flex items-center gap-2">
        <InkstoneMark className="size-6" />
        <span className="font-serif text-[15px] font-semibold">{tr("易书")}</span>
      </Link>
      {/* 窄屏顶栏只保留：品牌 + 当前页高频动作 + 设置；闪念/主题/导入收进 ⋯ 菜单 */}
      <div className="flex shrink-0 items-center gap-1">
        {onLibrary ? (
          <>
            <IconButton label={tr("搜索作品")} onClick={() => dispatchLibraryAction("search")}>
              <Search className="size-4" />
            </IconButton>
            <IconButton label={tr("新建作品")} onClick={() => dispatchLibraryAction("create")}>
              <Plus className="size-4" />
            </IconButton>
          </>
        ) : null}
        <button
          type="button"
          aria-label={tr("设置")}
          onClick={dispatchOpenSettings}
          className="flex size-8 items-center justify-center rounded-md text-ink-2 hover:bg-surface-2"
        >
          <Settings className="size-4" />
        </button>
        <Dropdown
          width={196}
          trigger={
            <IconButton label={tr("更多")}>
              <Ellipsis className="size-4" />
            </IconButton>
          }
          items={moreItems}
        />
      </div>
    </div>
  );
}

function NovelTitlebar({ novelId, active, tr }: { novelId: string; active?: AppShellActive; tr: Translate }) {
  const pathname = usePathname();
  const { data: novel } = useApi<Novel>(`/api/novels/${novelId}`);
  const back = novelBackTarget(pathname, novelId);

  return (
    <header className="yf-desktop-titlebar sticky top-[calc(3rem_+_var(--yf-safe-top,0px))] z-20 border-b border-line bg-paper/90 backdrop-blur md:top-0">
      <div className="yf-desktop-titlebar-row flex h-12 items-center gap-2 px-3 md:px-5">
        <Link
          href={back.href}
          aria-label={tr(back.label)}
          className="flex size-7 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
        >
          <ChevronLeft className="size-4" />
        </Link>
        <span className="min-w-0 truncate font-serif text-[15px] font-semibold text-ink">{novel?.title ?? tr("加载中…")}</span>
        {novel?.genre ? (
          <span className="hidden shrink-0 rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] text-ink-3 sm:inline">
            {tr(novel.genre)}
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          <Link
            href={`/editor/${novelId}`}
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[12px] font-medium text-accent-ink transition-colors hover:bg-accent-hover"
          >
            <LinkPendingIcon className="size-3.5">
              <PenLine className="size-3.5" />
            </LinkPendingIcon>{" "}
            {tr("继续写作")}
          </Link>
        </div>
      </div>
      {/* 窄屏隐藏作品 Tab 条：titlebar 已是单行「← + 书名 + 继续写作」，快捷入口在页内 */}
      <div className="scroll-thin hidden items-center gap-0.5 overflow-x-auto px-2 md:flex md:px-4">
        {novelTabs(novelId).map((tab) => {
          const tabActive = active === tab.key;
          return (
            <Link
              key={tab.key}
              href={tab.href}
              className={cn(
                "relative inline-flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 py-2 text-[13px] transition-colors",
                tabActive ? "border-accent font-medium text-ink" : "border-transparent text-ink-3 hover:text-ink-2",
              )}
            >
              <tab.icon className="size-3.5" />
              {tr(tab.label)}
            </Link>
          );
        })}
      </div>
    </header>
  );
}

export function AppShell({
  novelId,
  active,
  children,
  flush = false,
}: {
  novelId?: string;
  active?: AppShellActive;
  children: React.ReactNode;
  /** 全高页面（编辑器）不套页面 padding、不出现整页滚动 */
  flush?: boolean;
}) {
  const pathname = usePathname();
  const tr = useT();
  const [mode, setMode, mounted] = useThemeMode();
  const resolved = mounted ? resolveTheme(mode) : "light";
  const toggleTheme = () => setMode(resolved === "dark" ? "light" : "dark");

  return (
    <div className={cn("flex bg-paper text-ink", flush ? "h-dvh overflow-hidden" : "min-h-dvh")}>
      <SideRail pathname={pathname} resolved={resolved} tr={tr} novelId={novelId} onToggleTheme={toggleTheme} />
      <MobileTopBar pathname={pathname} resolved={resolved} tr={tr} novelId={novelId} onToggleTheme={toggleTheme} />

      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col",
          flush ? "h-dvh overflow-hidden" : "pt-[calc(3rem_+_var(--yf-safe-top,0px))] md:pt-0",
        )}
      >
        {active === "library" && <div className="yf-library-drag" aria-hidden="true" />}
        {novelId ? <NovelTitlebar novelId={novelId} active={active} tr={tr} /> : null}
        <main className={cn("min-w-0 flex-1", flush ? "overflow-hidden" : "")}>{children}</main>
      </div>
    </div>
  );
}

export default AppShell;
