"use client";

import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  Archive,
  BookOpen,
  FileText,
  FlaskConical,
  Globe,
  ListTree,
  MapPin,
  MapPinned,
  Network,
  ScrollText,
  Search,
  ShieldCheck,
  User,
} from "lucide-react";

import { Dialog, Input, Kbd, Spinner } from "@/components/ui/kit";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import { apiGet } from "@/lib/client/api";
import type { Chapter, SearchResult } from "@/lib/types";
import { isLocalModeActive } from "@/lib/mobile/hub-connection";
import { openUniverseWorkbench } from "@/components/universe/open";
import { openSandboxWorkbench } from "@/components/sandbox/open";
import type { EditorLeftTab } from "./LeftPanel";
import { stashPendingCodexCard } from "./CodexPanel";

interface PaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly novelId: string;
  readonly chapters: Chapter[];
  readonly onOpenChapter: (chapterId: string) => void;
  readonly onOpenTab: (tab: EditorLeftTab) => void;
  readonly onOpenReview: () => void;
}

type LaunchKind = "universe" | "review" | "sandbox";

interface TabCommand {
  readonly kind: "tab";
  readonly id: string;
  readonly tab: EditorLeftTab;
  readonly titleKey: string;
  readonly hintKey: string;
  readonly glyph: ReactNode;
}

interface LaunchCommand {
  readonly kind: LaunchKind;
  readonly id: string;
  readonly titleKey: string;
  readonly hintKey: string;
  readonly glyph: ReactNode;
}

interface ResultCommand {
  readonly kind: "result";
  readonly id: string;
  readonly hit: SearchResult;
}

type PaletteCommand = TabCommand | LaunchCommand | ResultCommand;

const TAB_COMMANDS: readonly TabCommand[] = [
  {
    kind: "tab",
    id: "tab:toc",
    tab: "toc",
    titleKey: "打开目录",
    hintKey: "章节结构、新建 / 重命名章节",
    glyph: <ListTree className="size-4" />,
  },
  {
    kind: "tab",
    id: "tab:outline",
    tab: "outline",
    titleKey: "打开章纲",
    hintKey: "总纲、卷纲、本章章纲",
    glyph: <ScrollText className="size-4" />,
  },
  {
    kind: "tab",
    id: "tab:codex",
    tab: "codex",
    titleKey: "打开设定",
    hintKey: "角色、地点、世界观、伏笔",
    glyph: <BookOpen className="size-4" />,
  },
  {
    kind: "tab",
    id: "tab:archives",
    tab: "archives",
    titleKey: "打开档案",
    hintKey: "逐章故事档案与冲突",
    glyph: <Archive className="size-4" />,
  },
  {
    kind: "tab",
    id: "tab:relations",
    tab: "relations",
    titleKey: "打开叙事",
    hintKey: "伏笔、关系图与故事时间线",
    glyph: <Network className="size-4" />,
  },
];

const LAUNCH_COMMANDS: readonly LaunchCommand[] = [
  {
    kind: "universe",
    id: "launch:universe",
    titleKey: "宇宙与资产",
    hintKey: "共享宇宙、地图、道具与情绪板",
    glyph: <Globe className="size-4" />,
  },
  {
    kind: "review",
    id: "launch:review",
    titleKey: "审阅与试读",
    hintKey: "吃书体检、本地存证与试读批注",
    glyph: <ShieldCheck className="size-4" />,
  },
  {
    kind: "sandbox",
    id: "launch:sandbox",
    titleKey: "剧情沙盘",
    hintKey: "推演分支、编剧圆桌与双文风竞技场",
    glyph: <FlaskConical className="size-4" />,
  },
];

const LOCAL_HIDDEN_TABS: readonly EditorLeftTab[] = ["archives", "codex", "relations"];

const RESULT_CATEGORIES: ReadonlyArray<readonly [SearchResult["type"], string]> = [
  ["novel", "作品"],
  ["chapter", "章节"],
  ["character", "角色"],
  ["location", "地点"],
  ["world", "设定"],
  ["archive", "档案"],
  ["foreshadow", "伏笔"],
];

function categoryLabel(type: SearchResult["type"]): string {
  const found = RESULT_CATEGORIES.find(([key]) => key === type);
  return found ? found[1] : type;
}

const RESULT_GLYPHS: Record<SearchResult["type"], ReactNode> = {
  novel: <BookOpen className="size-4" />,
  chapter: <FileText className="size-4" />,
  character: <User className="size-4" />,
  location: <MapPinned className="size-4" />,
  world: <MapPin className="size-4" />,
  archive: <Archive className="size-4" />,
  foreshadow: <BookOpen className="size-4" />,
};

function glyphForResult(type: SearchResult["type"]): ReactNode {
  return RESULT_GLYPHS[type] ?? <BookOpen className="size-4" />;
}

function CommandRow({
  command,
  active,
  onHover,
  onActivate,
}: {
  command: PaletteCommand;
  active: boolean;
  onHover: () => void;
  onActivate: () => void;
}) {
  const tr = useT();
  const isResult = command.kind === "result";
  const title = isResult ? command.hit.title : tr(command.titleKey);
  const hint = isResult
    ? `${tr(categoryLabel(command.hit.type))}${command.hit.snippet ? ` · ${command.hit.snippet}` : ""}`
    : tr(command.hintKey);
  const glyph = isResult ? glyphForResult(command.hit.type) : command.glyph;
  return (
    <li>
      <button
        type="button"
        onMouseEnter={onHover}
        onClick={onActivate}
        className={cn(
          "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors",
          active ? "bg-accent-soft text-ink" : "text-ink-2 hover:bg-surface-2",
        )}
      >
        <span className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-surface-2 text-ink-3">
          {glyph}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12.5px] font-medium text-ink">{title}</span>
          <span className="mt-0.5 block truncate text-[10.5px] text-ink-3">{hint}</span>
        </span>
      </button>
    </li>
  );
}

/** ⌘K 命令面板：搜全书（章节 / 角色 / 设定 / 档案），回车直达；空输入列出页签与工作台。 */
export function CommandPalette({
  open, onOpenChange, novelId, chapters,
  onOpenChapter, onOpenTab, onOpenReview,
}: PaletteProps) {
  const tr = useT();
  const [queryText, setQueryText] = useState("");
  const [hits, setHits] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);

  // 关闭时清空，下次打开是干净状态
  useEffect(() => {
    if (open) return;
    setQueryText("");
    setHits([]);
    setBusy(false);
    setSelectedIndex(0);
  }, [open]);

  // 输入防抖后走 /api/search，只保留当前作品的条目
  useEffect(() => {
    if (!open) return;
    const term = queryText.trim();
    if (!term) {
      setHits([]);
      setBusy(false);
      return;
    }
    let cancelled = false;
    setBusy(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const payload = await apiGet<{ items: SearchResult[] }>(
            `/api/search?q=${encodeURIComponent(term)}&novelId=${encodeURIComponent(novelId)}`,
          );
          if (cancelled) return;
          const filtering = (payload?.items ?? []).filter(
            (item) => item.novelId === novelId && item.type !== "novel",
          );
          setHits(filtering.slice(0, 20));
        } catch {
          if (!cancelled) setHits([]);
        } finally {
          if (!cancelled) setBusy(false);
        }
      })();
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, queryText, novelId]);

  const commands: PaletteCommand[] = useMemo(() => {
    const term = queryText.trim();
    if (!term) {
      if (isLocalModeActive()) {
        return TAB_COMMANDS.filter((command) => !LOCAL_HIDDEN_TABS.includes(command.tab));
      }
      return [...TAB_COMMANDS, ...LAUNCH_COMMANDS];
    }
    const lower = term.toLowerCase();
    const matchedLaunches = LAUNCH_COMMANDS.filter((command) =>
      `${tr(command.titleKey)} ${tr(command.hintKey)}`.toLowerCase().includes(lower),
    );
    const resultCommands: ResultCommand[] = hits.map((hit) => ({
      kind: "result",
      id: `${hit.type}:${hit.id}`,
      hit,
    }));
    return [...matchedLaunches, ...resultCommands];
  }, [queryText, hits, tr]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [commands]);

  const openResult = (target: SearchResult) => {
    if (target.type === "chapter") {
      onOpenChapter(target.chapterId ?? target.id);
      return;
    }
    if (
      target.type === "character"
      || target.type === "world"
      || target.type === "location"
      || target.type === "foreshadow"
    ) {
      onOpenTab("codex");
      // 切页签到 CodexPanel 挂载、再到 /api 数据返回之间有异步窗口：先暂存请求再派发事件，避免竞态丢卡片。
      stashPendingCodexCard({ novelId, kind: target.type, id: target.id });
      window.setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent("yanfield:open-card", {
            detail: { kind: target.type, id: target.id },
          }),
        );
      }, 0);
      return;
    }
    if (target.type === "archive") {
      onOpenTab("archives");
    }
  };

  const activate = (command: PaletteCommand) => {
    onOpenChange(false);
    switch (command.kind) {
      case "tab":
        onOpenTab(command.tab);
        return;
      case "universe":
        openUniverseWorkbench({ novelId, view: "universes" });
        return;
      case "review":
        onOpenReview();
        return;
      case "sandbox":
        openSandboxWorkbench({ novelId, tab: "sandbox" });
        return;
      default:
        break;
    }
    if (command.kind === "result") {
      openResult(command.hit);
    }
  };

  const stopKey = (event: KeyboardEvent<HTMLInputElement>) => {
    event.preventDefault();
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const isDown = event.key === "ArrowDown";
    const isUp = event.key === "ArrowUp";
    if (isDown || isUp) {
      stopKey(event);
      if (commands.length === 0) return;
      const step = isDown ? 1 : -1;
      setSelectedIndex((index) => (index + step + commands.length) % commands.length);
      return;
    }
    if (event.key === "Enter") {
      stopKey(event);
      const target = commands[selectedIndex];
      if (target) activate(target);
    }
  };

  const nothingFound = !busy && queryText.trim().length > 0 && commands.length === 0;
  const emptyMessage = chapters.length === 0
    ? tr("这本书还没有可搜索的内容。")
    : tr("没找到匹配的章节 / 角色 / 设定 / 档案。");

  const dialogProps = {
    open,
    onClose: () => onOpenChange(false),
    title: tr("快速跳转"),
    description: tr("搜章节、角色、设定、档案；没输入时可直接打开页签与工作台"),
    width: 580,
  };
  const searchInputProps = {
    autoFocus: true,
    value: queryText,
    placeholder: tr("搜索章节、角色、设定、档案…"),
    "aria-label": tr("搜索"),
    className: "pl-8",
    onChange: (event: { target: { value: string } }) => setQueryText(event.target.value),
    onKeyDown: handleKeyDown,
  };
  const footerHints = [
    { id: "navigate", caps: ["↑", "↓"], caption: tr("选择") },
    { id: "open", caps: ["↵"], caption: tr("打开") },
    { id: "close", caps: ["Esc"], caption: tr("关闭") },
  ];

  return (
    <Dialog {...dialogProps}>
      <div className="space-y-2.5">
        <div className="relative">
          <Search
            aria-hidden
            className="text-ink-4 pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2"
          />
          <Input {...searchInputProps} />
          {busy ? <Spinner className="absolute right-2.5 top-1/2 -translate-y-1/2" /> : null}
        </div>
        <ul className="scroll-thin max-h-[46vh] space-y-0.5 overflow-y-auto">
          {commands.map((command, index) => (
            <CommandRow
              key={command.id}
              command={command}
              active={index === selectedIndex}
              onHover={() => setSelectedIndex(index)}
              onActivate={() => activate(command)}
            />
          ))}
        </ul>
        {nothingFound ? (
          <p className="text-ink-3 px-2 py-6 text-center text-[12px]">{emptyMessage}</p>
        ) : null}
        <div className="text-ink-4 flex items-center justify-between border-t border-line pt-2 text-[10.5px]">
          <span className="gap-1 flex items-center">
            {footerHints.map((hint, index) => (
              <span key={hint.id} className="gap-1 flex items-center">
                {index > 0 ? <span className="mx-1">·</span> : null}
                {hint.caps.map((cap) => (
                  <Kbd key={cap}>{cap}</Kbd>
                ))}
                {hint.caption}
              </span>
            ))}
          </span>
          <span className="gap-1 flex items-center">
            <Kbd>⌘</Kbd>
            <Kbd>K</Kbd>
          </span>
        </div>
      </div>
    </Dialog>
  );
}
