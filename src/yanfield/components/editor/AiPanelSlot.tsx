"use client";

import { AiPanel, type AiPanelProps } from "@/components/ai/AiPanel";

export type AiPanelSlotProps = Omit<AiPanelProps, "chapterId"> & {
  chapterId: string | null;
};

/** 右栏 AI 面板插槽：沿用面板入参模型，补齐无章节场景并整体透传。 */
export function AiPanelSlot(props: AiPanelSlotProps) {
  const panelProps: AiPanelProps = {
    ...props,
    chapterTitle: props.chapterTitle ?? null,
  };
  return <AiPanel {...panelProps} />;
}
