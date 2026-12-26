"use client";

/**
 * AppShell — 全站外壳。
 *
 * 宽屏：左侧「晨霜」导轨（品牌 → 书架 / 设置 / 闪念 → 主题 / 仓库），所有入口走同一张表，
 *       只有「链接 / 外链 / 动作」三种渲染形态。
 * 窄屏：吸顶工具条，书架页露出搜索与新建，其余收进 ⋯ 溢出菜单。
 * 作品内：再叠一条标题栏（返回 · 书名 · 类型徽标 · 继续写作）与宽屏才展开的二级导航。
 *
 * 用法：`<AppShell novelId? active? flush?>{children}</AppShell>`。
 */
import { useCallback, useEffect, useState, type ComponentType, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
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
import { GITHUB_URL } from "@/components/landing/constants";
import { novelBackTarget } from "@/lib/app-nav";
import { InkstoneMark } from "@/components/brand/InkstoneMark";
import { LinkPendingIcon } from "@/components/ui/LinkPendingIcon";
import { Dropdown, IconButton, Tooltip } from "@/components/ui/kit";
import { openSparkInbox } from "@/components/spark/open";
import { useApi } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";
import { applyTheme, getStoredTheme, resolveTheme, type ThemeMode } from "@/lib/ui/theme";
import type { Novel } from "@/lib/types";

export type AppShellActive =
  | "library"
  | "editor"
  | "outline"
  | "overview"
  | "bible"
  | "archives"
  | "settings";

type Translate = ReturnType<typeof useT>;
type Glyph = ComponentType<{ className?: string }>;

/** 书架在高亮判定上覆盖的三类路由前缀。 */
const SHELF_PREFIXES = ["/library", "/novel", "/editor"] as const;

/** 窄屏顶栏在书架页额外露出的两个高频动作。 */
const SHELF_ACTIONS = [
  { key: "search", label: "搜索作品", Glyph: Search },
  { key: "create", label: "新建作品", Glyph: Plus },
] as const;

/** 进入一部作品后的二级导航。 */
function novelTabs(novelId: string) {
  return [
    { Icon: LayoutDashboard, label: "概览", key: "overview", href: `/novel/${novelId}` },
    { Icon: PenLine, label: "写作", key: "editor", href: `/editor/${novelId}` },
  ] as const;
}

/** 导轨按钮外观：常态中性，当前项是一枚强调色药丸。 */
function railTone(current: boolean): string {
  return cn(
    "flex size-11 items-center justify-center rounded-2xl transition-colors duration-150",
    current ? "bg-accent-soft text-accent" : "text-ink-3 hover:bg-surface-2 hover:text-ink",
  );
}

/** 二级导航胶囊外观。 */
function tabTone(current: boolean): string {
  return cn(
    "inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-[13px] transition-colors duration-150",
    current ? "bg-accent-soft font-medium text-accent" : "text-ink-3 hover:bg-surface-2 hover:text-ink-2",
  );
}

/** 页面内事件广播：外壳只负责发事件，面板状态由各页面自己接管。 */
function emit(name: string, detail?: unknown): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

const dispatchLibraryAction = (action: "search" | "create" | "import" | "demo") =>
  emit("yanfield:library-action", action);

const dispatchOpenSettings = () => emit("yanfield:open-settings");

/** 主题档位：首帧固定浅色，挂载后读一次存储并同步到样式，避免水合不一致。 */
function useThemeMode() {
  const [state, setState] = useState<{ mode: ThemeMode; ready: boolean }>({ mode: "light", ready: false });

  useEffect(() => {
    const stored = getStoredTheme();
    applyTheme(stored, false);
    setState({ mode: stored, ready: true });
  }, []);

  const update = useCallback((next: ThemeMode) => {
    applyTheme(next, true);
    setState((previous) => ({ ...previous, mode: next }));
  }, []);

  return { mode: state.mode, ready: state.ready, update };
}

type RailEntry = {
  id: string;
  /** 已本地化：既作无障碍名称，也作悬浮提示。 */
  label: string;
  Glyph: Glyph;
  /** 有 href 渲染为链接；配合 external 走新窗口外链。 */
  href?: string;
  external?: boolean;
  /** 无 href 时渲染为按钮。 */
  run?: () => void;
  current: boolean;
};

/** 导轨单元：同一套外观下区分「站内链接 / 外部链接 / 原地动作」三种形态。 */
function RailSlot({ entry }: { entry: RailEntry }) {
  const glyph = <entry.Glyph className="size-[18px]" />;
  const tone = railTone(entry.current);

  if (!entry.href) {
    return (
      <Tooltip label={entry.label} side="right">
        <button type="button" aria-label={entry.label} onClick={entry.run} className={tone}>
          {glyph}
        </button>
      </Tooltip>
    );
  }

  return (
    <Tooltip label={entry.label} side="right">
      {entry.external ? (
        <a
          href={entry.href}
          target="_blank"
          rel="noreferrer noopener"
          aria-label={entry.label}
          className={tone}
        >
          {glyph}
        </a>
      ) : (
        <Link href={entry.href} aria-label={entry.label} className={tone}>
          {glyph}
        </Link>
      )}
    </Tooltip>
  );
}

/** 宽屏导轨：品牌、常驻入口、闪念、主题与仓库。 */
function RailNav({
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
  const themeLabel = resolved === "dark" ? tr("切换到浅色主题") : tr("切换到深色主题");
  const themeGlyph = resolved === "dark" ? Sun : Moon;
  const onShelf = SHELF_PREFIXES.some((prefix) => pathname.startsWith(prefix));

  const primary: RailEntry[] = [
    { id: "library", label: tr("书架"), Glyph: Library, href: "/library", current: onShelf },
    { id: "settings", label: tr("设置"), Glyph: Settings, run: dispatchOpenSettings, current: pathname === "/settings" },
    { id: "spark", label: tr("闪念收件箱"), Glyph: Sparkles, run: () => openSparkInbox({ novelId }), current: false },
  ];

  const utility: RailEntry[] = [
    { id: "theme", label: themeLabel, Glyph: themeGlyph, run: onToggleTheme, current: false },
    { id: "repo", label: "GitHub", Glyph: CodeXml, href: GITHUB_URL, external: true, current: false },
  ];

  return (
    <nav
      aria-label={tr("主导航")}
      className="sticky top-0 z-30 hidden h-dvh w-[68px] shrink-0 flex-col items-center gap-2 border-r border-line bg-paper-deep py-5 md:flex"
    >
      <Link
        href="/"
        aria-label={tr("易书首页")}
        className="mb-3 flex size-11 items-center justify-center rounded-2xl bg-surface/70 transition-transform duration-300 hover:scale-105"
      >
        <InkstoneMark className="size-8" />
      </Link>

      <div className="flex flex-1 flex-col items-center gap-1">
        {primary.map((entry) => (
          <RailSlot key={entry.id} entry={entry} />
        ))}
      </div>

      <div className="mt-auto flex flex-col items-center gap-1 border-t border-line pt-3">
        {utility.map((entry) => (
          <RailSlot key={entry.id} entry={entry} />
        ))}
      </div>
    </nav>
  );
}

/** 窄屏顶栏：品牌 + 当前页高频动作 + 设置；闪念、主题与导入收进 ⋯ 菜单。 */
function CompactTopBar({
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
  const onShelf = pathname === "/" || pathname === "/library";
  const themeLabel = resolved === "dark" ? tr("切换到浅色主题") : tr("切换到深色主题");

  const overflow = [
    ...(onShelf
      ? [
          { label: tr("导入书稿"), icon: <PenLine className="size-3.5" />, onSelect: () => dispatchLibraryAction("import") },
          { label: tr("示例作品"), icon: <Sparkles className="size-3.5" />, onSelect: () => dispatchLibraryAction("demo") },
          { separator: true as const },
        ]
      : [
          { label: tr("书架"), icon: <Library className="size-3.5" />, onSelect: () => { window.location.assign("/library"); } },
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
      <Link href="/" className="flex items-center gap-2.5">
        <InkstoneMark className="size-7" />
        <span className="font-serif text-[16px] font-semibold">{tr("易书")}</span>
      </Link>

      <div className="flex shrink-0 items-center gap-1">
        {onShelf
          ? SHELF_ACTIONS.map(({ key, label, Glyph }) => (
              <IconButton key={key} label={tr(label)} onClick={() => dispatchLibraryAction(key)}>
                <Glyph className="size-4" />
              </IconButton>
            ))
          : null}
        <IconButton label={tr("设置")} onClick={dispatchOpenSettings}>
          <Settings className="size-4" />
        </IconButton>
        <Dropdown
          width={196}
          items={overflow}
          trigger={
            <IconButton label={tr("更多")}>
              <Ellipsis className="size-4" />
            </IconButton>
          }
        />
      </div>
    </div>
  );
}

/** 作品内标题栏：返回、书名、类型徽标、继续写作，以及宽屏才显示的二级导航。 */
function NovelHeader({ novelId, active, tr }: { novelId: string; active?: AppShellActive; tr: Translate }) {
  const pathname = usePathname();
  const { data: novel } = useApi<Novel>(`/api/novels/${novelId}`);
  const back = novelBackTarget(pathname, novelId);
  const tabs = novelTabs(novelId);
  const heading = novel?.title ?? tr("加载中…");

  return (
    <header className="yf-desktop-titlebar sticky top-[calc(3rem_+_var(--yf-safe-top,0px))] z-20 border-b border-line bg-paper/90 backdrop-blur md:top-0">
      <div className="yf-desktop-titlebar-row flex h-12 items-center gap-2 px-3 md:px-5">
        <Link
          href={back.href}
          aria-label={tr(back.label)}
          className="flex size-8 items-center justify-center rounded-xl text-ink-3 hover:bg-surface-3 hover:text-ink"
        >
          <ChevronLeft className="size-5" />
        </Link>

        <span className="min-w-0 flex-1 truncate font-serif text-[16px] font-semibold text-ink">{heading}</span>

        {novel?.genre ? (
          <span className="hidden shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] text-ink-3 sm:inline-block">
            {tr(novel.genre)}
          </span>
        ) : null}

        <Link
          href={`/editor/${novelId}`}
          className="ml-auto inline-flex h-7 items-center gap-1.5 rounded-xl bg-accent px-3 text-[13px] font-semibold text-accent-ink transition-colors hover:bg-accent/90"
        >
          <LinkPendingIcon className="size-4">
            <PenLine className="size-3.5" />
          </LinkPendingIcon>
          {tr("继续写作")}
        </Link>
      </div>

      {/* 窄屏隐藏作品 Tab 条：标题栏已是单行「← + 书名 + 继续写作」，快捷入口在页内 */}
      <div className="scroll-thin hidden items-center gap-1 overflow-x-auto px-2 md:flex md:px-4">
        {tabs.map((tab) => (
          <Link key={tab.key} href={tab.href} className={tabTone(active === tab.key)}>
            {tr(tab.label)}
            <tab.Icon className="size-3.5" />
          </Link>
        ))}
      </div>
    </header>
  );
}

export type AppShellProps = {
  /** 当前作品 id；有值时渲染作品内标题栏与二级导航。 */
  readonly novelId?: string;
  /** 当前激活的导航项。 */
  readonly active?: AppShellActive;
  readonly children: ReactNode;
  /** 全高页面（编辑器）不套页面 padding、不出现整页滚动。 */
  readonly flush?: boolean;
};

export function AppShell({ novelId, active, children, flush = false }: AppShellProps) {
  const pathname = usePathname();
  const tr = useT();
  const { mode, ready, update } = useThemeMode();
  const resolved = ready ? resolveTheme(mode) : "light";
  const toggleTheme = () => update(resolved === "dark" ? "light" : "dark");

  return (
    <div className={cn(flush ? "h-dvh overflow-hidden" : "min-h-dvh", "flex bg-paper text-ink")}>
      <RailNav pathname={pathname} resolved={resolved} tr={tr} novelId={novelId} onToggleTheme={toggleTheme} />
      <CompactTopBar pathname={pathname} resolved={resolved} tr={tr} novelId={novelId} onToggleTheme={toggleTheme} />

      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col",
          flush ? "h-dvh overflow-hidden" : "pt-[calc(3rem_+_var(--yf-safe-top,0px))] md:pt-0",
        )}
      >
        {active === "library" ? <div className="yf-library-drag" aria-hidden="true" /> : null}
        {novelId ? <NovelHeader novelId={novelId} active={active} tr={tr} /> : null}
        <main className={cn("min-w-0 flex-1", flush && "overflow-hidden")}>{children}</main>
      </div>
    </div>
  );
}

export default AppShell;
