"use client";

import * as React from "react";
import { Archive, BookOpen, ListTree, Network, ScrollText, Sparkles } from "lucide-react";

import { type TabItem } from "@/components/ui/kit";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import { isLocalModeActive } from "@/lib/mobile/hub-connection";
import type { EditorTab, NovelTree, TreeActions } from "@/lib/editor/types";
import type { AppSettings } from "@/lib/types";
import { NarrativeWorkbenchPanel } from "@/components/narrative/NarrativeWorkbenchPanel";
import { ArchiveInlinePanel } from "./ArchiveInlinePanel";
import { ChapterTree, type ChapterMemoryStateMap } from "./ChapterTree";
import { CodexPanel } from "./CodexPanel";
import { MemeLibraryPanel } from "./MemeLibraryPanel";
import { OutlineInlinePanel } from "./OutlineInlinePanel";

/** 左栏页签：目录 / 章纲 / 设定 / 档案 / 叙事；梗库模块开启时追加「梗库」。 */
export type EditorLeftTab = EditorTab | "codex" | "relations" | "memes";

const LEFT_TAB_VALUES: readonly EditorLeftTab[] = ["toc", "outline", "codex", "archives", "relations", "memes"];

function isEditorLeftTab(raw: unknown): raw is EditorLeftTab {
  return typeof raw === "string" && (LEFT_TAB_VALUES as readonly string[]).includes(raw);
}

type TabDefinition = {
  readonly id: EditorLeftTab;
  readonly labelKey: string;
  readonly glyph: React.ReactNode;
  readonly requiresMemes?: boolean;
};

const TAB_DEFINITIONS: readonly TabDefinition[] = [
  { id: "toc", labelKey: "目录", glyph: <ListTree className="size-3.5" /> },
  { id: "outline", labelKey: "章纲", glyph: <ScrollText className="size-3.5" /> },
  { id: "codex", labelKey: "设定", glyph: <BookOpen className="size-3.5" /> },
  { id: "archives", labelKey: "档案", glyph: <Archive className="size-3.5" /> },
  { id: "relations", labelKey: "叙事", glyph: <Network className="size-3.5" /> },
  { id: "memes", labelKey: "梗库", glyph: <Sparkles className="size-3.5" />, requiresMemes: true },
];

interface RailProps {
  readonly novelId: string;
  readonly tree: NovelTree | null;
  readonly loading: boolean;
  readonly currentChapterId: string | null;
  readonly currentVolumeId: string | null;
  readonly tab: EditorLeftTab;
  readonly onTabChange: (tab: EditorLeftTab) => void;
  readonly actions: TreeActions;
  readonly onSelectChapter: (chapterId: string) => Promise<boolean>;
  readonly memeEnabled: boolean;
  readonly memeConfig: AppSettings["memes"];
  readonly onMemeInserted?: () => void;
  readonly memoryStates?: ChapterMemoryStateMap;
  readonly onOpenMemoryReview?: (chapterId: string) => void;
}

function TabStripButton({ item, active, onPick }: { item: TabItem; active: boolean; onPick: () => void }) {
  const tabSemantics = {
    type: "button" as const,
    role: "tab" as const,
    "aria-selected": active,
  };
  return (
    <button
      {...tabSemantics}
      onClick={onPick}
      className={cn(
        "min-w-0 flex-1 rounded-md px-0.5 py-1 text-[11.5px] leading-tight transition-colors duration-150 flex items-center justify-center",
        active
          ? "bg-surface-2 font-medium text-ink shadow-sm"
          : "text-ink-3 hover:bg-surface-2/70 hover:text-ink",
      )}
    >
      <span className="max-w-full break-words">{item.label}</span>
    </button>
  );
}

/** 编辑器左栏：目录 / 章纲 / 设定 / 档案 / 叙事 五个标签页（梗库可选） */
export const LeftPanel = React.memo(function LeftPanel(props: RailProps) {
  const translate = useT();
  const localOnly = isLocalModeActive();
  const [mountedTabs, setMountedTabs] = React.useState<Set<EditorLeftTab>>(() => new Set([props.tab]));

  React.useEffect(() => {
    setMountedTabs((previous) => {
      if (previous.has(props.tab)) return previous;
      const next = new Set(previous);
      next.add(props.tab);
      return next;
    });
  }, [props.tab]);

  const tabs: TabItem[] = TAB_DEFINITIONS
    .filter((entry) => !entry.requiresMemes || (props.memeEnabled && !localOnly))
    .map((entry) => ({
      value: entry.id,
      label: translate(entry.labelKey),
      icon: entry.glyph,
    }));

  const renderPane = (key: EditorLeftTab): React.ReactNode => {
    switch (key) {
      case "toc":
        return (
          <ChapterTree
            novelId={props.novelId}
            tree={props.tree}
            loading={props.loading}
            currentChapterId={props.currentChapterId}
            currentVolumeId={props.currentVolumeId}
            actions={props.actions}
            onSelectChapter={props.onSelectChapter}
            memoryStates={props.memoryStates}
            onOpenMemoryReview={props.onOpenMemoryReview}
          />
        );
      case "outline":
        return (
          <OutlineInlinePanel
            novelId={props.novelId}
            chapterId={props.currentChapterId}
            onSelectChapter={props.onSelectChapter}
          />
        );
      case "codex":
        return <CodexPanel novelId={props.novelId} />;
      case "archives":
        return <ArchiveInlinePanel novelId={props.novelId} currentChapterId={props.currentChapterId} />;
      case "relations":
        return (
          <NarrativeWorkbenchPanel
            novelId={props.novelId}
            currentChapterId={props.currentChapterId}
            onSelectChapter={props.onSelectChapter}
          />
        );
      case "memes":
        return (
          <MemeLibraryPanel
            novelId={props.novelId}
            chapterId={props.currentChapterId}
            enabled={props.memeEnabled}
            onMemeInserted={props.onMemeInserted}
          />
        );
      default:
        return null;
    }
  };

  const visibleKeys = LEFT_TAB_VALUES.filter(
    (key) => mountedTabs.has(key) && (key !== "memes" || (props.memeEnabled && !localOnly)),
  );
  const paneEntries = visibleKeys.map((key) => ({ key, content: renderPane(key) }));

  return (
    <div data-yf-reference-sidebar className="flex h-full min-h-0 w-full min-w-0 flex-col bg-surface">
      <div className="shrink-0 border-b border-line px-2 py-1.5">
        <div className="flex gap-1" role="tablist" aria-label={translate("左栏页签")}>
          {tabs.map((item) => (
            <TabStripButton
              key={item.value}
              item={item}
              active={item.value === props.tab}
              onPick={() => {
                if (isEditorLeftTab(item.value)) props.onTabChange(item.value);
              }}
            />
          ))}
        </div>
      </div>
      <div className="min-h-0 w-full min-w-0 flex-1 overflow-hidden">
        {paneEntries.map(({ key, content }) => (
          <div
            key={key}
            className={cn(
              props.tab === key ? "h-full min-h-0" : "hidden",
              key === "relations" && "overflow-y-auto scroll-thin",
            )}
          >
            {content}
          </div>
        ))}
      </div>
    </div>
  );
});
