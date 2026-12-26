"use client";

import * as React from "react";
import { isSaveShortcut } from "@/lib/editor/navigation";
import { useHotkeys } from "@/lib/ui/hooks";
import type { NarrowDrawer, NarrowDrawerAction } from "@/lib/ui/panel-layout";
import type { EditorLeftTab } from "./LeftPanel";

interface UseEditorShortcutsOptions {
  isDesktop: boolean;
  memeEnabled: boolean;
  immersive: boolean;
  narrowDrawer: NarrowDrawer;
  setTab: (value: EditorLeftTab | ((prev: EditorLeftTab) => EditorLeftTab)) => void;
  setLeftOpen: (value: boolean | ((prev: boolean) => boolean)) => void;
  dispatchNarrowDrawer: React.Dispatch<NarrowDrawerAction>;
  setPaletteOpen: React.Dispatch<React.SetStateAction<boolean>>;
  saveChapter: () => void;
  flush: () => Promise<void>;
  requestAiFocus: () => void;
  toggleLeft: () => void;
  toggleRight: () => void;
  toggleImmersive: () => void;
  exitImmersive: () => void;
}

const PANEL_TABS: readonly EditorLeftTab[] = ["toc", "outline", "codex", "archives", "relations", "memes"];

const TAB_SHORTCUTS: ReadonlyArray<readonly [string, EditorLeftTab]> = [
  ["mod+shift+1", "toc"],
  ["mod+shift+2", "outline"],
  ["mod+shift+3", "codex"],
  ["mod+shift+4", "archives"],
  ["mod+shift+5", "relations"],
  ["mod+shift+6", "memes"],
];

function isEditorLeftTab(value: unknown): value is EditorLeftTab {
  return typeof value === "string" && (PANEL_TABS as readonly string[]).includes(value);
}

/**
 * 写作台快捷键绑定、保存快捷拦截、左侧页签展开及外部面板事件监听。
 */
export function useEditorShortcuts({
  isDesktop,
  memeEnabled,
  immersive,
  narrowDrawer,
  setTab,
  setLeftOpen,
  dispatchNarrowDrawer,
  setPaletteOpen,
  saveChapter,
  flush,
  requestAiFocus,
  toggleLeft,
  toggleRight,
  toggleImmersive,
  exitImmersive,
}: UseEditorShortcutsOptions) {
  const openLeftTab = React.useCallback(
    (next: EditorLeftTab) => {
      setTab(next);
      if (isDesktop) {
        setLeftOpen(true);
        return;
      }
      dispatchNarrowDrawer({ type: "open", side: "left" });
    },
    [isDesktop, setTab, setLeftOpen, dispatchNarrowDrawer],
  );

  const closeNarrowDrawerAfterInsert = React.useCallback(() => {
    if (!isDesktop) dispatchNarrowDrawer({ type: "close" });
  }, [isDesktop, dispatchNarrowDrawer]);

  React.useEffect(() => {
    const interceptSave = (evt: KeyboardEvent) => {
      if (isSaveShortcut(evt)) {
        evt.preventDefault();
        evt.stopPropagation();
        saveChapter();
      }
    };
    window.addEventListener("keydown", interceptSave, true);
    return () => window.removeEventListener("keydown", interceptSave, true);
  }, [saveChapter]);

  const hotkeyMap = React.useMemo(() => {
    const map: Record<string, (event: KeyboardEvent) => void> = {};
    const dismiss = () => {
      if (narrowDrawer !== "none") {
        dispatchNarrowDrawer({ type: "escape" });
      } else if (immersive) {
        exitImmersive();
      }
    };
    const plainActions: ReadonlyArray<readonly [string, () => void]> = [
      ["alt+j", requestAiFocus],
      ["alt+1", toggleLeft],
      ["alt+2", toggleRight],
      ["alt+3", toggleImmersive],
    ];
    for (const [combo, run] of plainActions) {
      map[combo] = (event) => {
        event.preventDefault();
        run();
      };
    }
    for (const [combo, tab] of TAB_SHORTCUTS) {
      map[combo] = (event) => {
        if (tab === "memes" && !memeEnabled) return;
        event.preventDefault();
        openLeftTab(tab);
      };
    }
    map["mod+k"] = (event) => {
      event.preventDefault();
      setPaletteOpen((open) => !open);
    };
    map.esc = dismiss;
    map.escape = dismiss;
    return map;
  }, [requestAiFocus, toggleLeft, toggleRight, toggleImmersive, memeEnabled, openLeftTab, setPaletteOpen, narrowDrawer, immersive, dispatchNarrowDrawer, exitImmersive]);

  useHotkeys(hotkeyMap, [hotkeyMap, flush]);

  React.useEffect(() => {
    const receivePanelRequest = (event: Event) => {
      const requested = (event as CustomEvent<{ tab?: EditorLeftTab }>).detail?.tab;
      if (!isEditorLeftTab(requested)) return;
      if (requested === "memes" && !memeEnabled) return;
      openLeftTab(requested);
    };
    window.addEventListener("yanfield:editor-panel", receivePanelRequest);
    return () => window.removeEventListener("yanfield:editor-panel", receivePanelRequest);
  }, [openLeftTab, memeEnabled]);

  return { openLeftTab, closeNarrowDrawerAfterInsert };
}
