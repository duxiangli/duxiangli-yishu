"use client";

import * as React from "react";

type SaveEditor = () => Promise<void>;

type ShortcutEvent = Pick<
  KeyboardEvent,
  "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing" | "defaultPrevented"
>;

/** 判断键盘事件是否为保存快捷键（Ctrl/Cmd+S，忽略输入法组合与已阻止的事件）。 */
export function isSaveShortcut(event: ShortcutEvent): boolean {
  const inhibited = event.defaultPrevented || event.isComposing || event.key === "Process";
  if (inhibited) return false;
  const withCommand = event.ctrlKey || event.metaKey;
  if (!withCommand || event.altKey || event.shiftKey) return false;
  return event.code === "KeyS" || event.key.toLowerCase() === "s";
}

export interface EditorSaveGuard {
  register(save: SaveEditor): () => void;
  flush(): Promise<void>;
  runExclusive<T>(chapterId: string, operation: () => Promise<T>): Promise<T>;
}

/** 保存调度实现：同一章节的写入按到达顺序串行，不同章节互不阻塞。 */
class ChapterSaveGuard implements EditorSaveGuard {
  private activeSave: SaveEditor | null = null;
  private readonly queues = new Map<string, Promise<void>>();

  register(save: SaveEditor): () => void {
    this.activeSave = save;
    return () => {
      if (this.activeSave === save) this.activeSave = null;
    };
  }

  async flush(): Promise<void> {
    if (this.activeSave === null) return;
    await this.activeSave();
  }

  async runExclusive<T>(chapterId: string, operation: () => Promise<T>): Promise<T> {
    const ahead = this.queues.get(chapterId);
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    this.queues.set(chapterId, gate);
    try {
      if (ahead !== undefined) await ahead;
      return await operation();
    } finally {
      openGate();
      if (this.queues.get(chapterId) === gate) this.queues.delete(chapterId);
    }
  }
}

export function createEditorSaveGuard(): EditorSaveGuard {
  return new ChapterSaveGuard();
}

export async function navigateAfterSaving(save: SaveEditor, navigate: () => void): Promise<void> {
  await save();
  navigate();
}

const GuardContext = React.createContext<EditorSaveGuard | null>(null);

export function EditorSaveGuardProvider({ children }: { children: React.ReactNode }) {
  const [guard] = React.useState(createEditorSaveGuard);
  return <GuardContext.Provider value={guard}>{children}</GuardContext.Provider>;
}

export function useEditorSaveGuard(): EditorSaveGuard {
  const guard = React.useContext(GuardContext);
  if (guard === null) throw new Error("EditorSaveGuardProvider 未挂载");
  return guard;
}
