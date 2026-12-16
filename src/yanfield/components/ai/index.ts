"use client";

/**
 * AI 组件出口：编辑器通过 `@/components/ai/AiPanel` 或本文件导入。
 * 值导出与对应 Props 类型合并为单行，便于外部统一从桶文件引用。
 */
export { AiPanel, type AiPanelProps } from "./AiPanel";
export { AiTaskBar, type AiTaskBarProps } from "./AiTaskBar";
export { ModelPicker, type ModelPickerProps } from "./ModelPicker";
export { WelcomePanel, type WelcomePanelProps } from "./WelcomePanel";
export type { ChatTab, PanelMode, MentionRef, UIMessage, ContextPreview } from "./types";
