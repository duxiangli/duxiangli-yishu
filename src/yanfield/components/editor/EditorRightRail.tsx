"use client";

import type { ReactNode } from "react";
import { useT } from "@/lib/i18n";
import { AiPanelSlot } from "./AiPanelSlot";
import { EditorErrorBoundary } from "./EditorErrorBoundary";

interface RightRailProps {
  readonly novelId: string;
  readonly chapterId: string | null;
  readonly chapterTitle: string | null;
  readonly onClose: () => void;
}

const SEGMENT_SEPARATOR = ":";
const EMPTY_CHAPTER_TOKEN = "none";

function boundaryResetKey(novelId: string, chapterId: string | null): string {
  return [novelId, chapterId ?? EMPTY_CHAPTER_TOKEN].join(SEGMENT_SEPARATOR);
}

function RailShell({ children }: { children: ReactNode }) {
  return (
    <aside className="bg-surface border-l border-line overflow-hidden flex-col flex h-full w-full min-h-0 min-w-0">
      <div className="min-h-0 min-w-0 overflow-hidden flex-1">{children}</div>
    </aside>
  );
}

/** 右栏：局部错误边界包住 AI 面板插槽，宽度由外层 aside 决定。 */
export function EditorRightRail({ novelId, chapterId, chapterTitle, onClose }: RightRailProps) {
  const tr = useT();
  const resetKey = boundaryResetKey(novelId, chapterId);
  const panelProps = {
    novelId,
    chapterId,
    chapterTitle,
    onClose,
    className: "min-w-0",
  };
  return (
    <RailShell>
      <EditorErrorBoundary resetKey={resetKey} title={tr("AI 面板")}>
        <AiPanelSlot {...panelProps} />
      </EditorErrorBoundary>
    </RailShell>
  );
}
