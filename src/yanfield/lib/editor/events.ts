import type { SelectionInfo } from "./types";

/**
 * 编辑器与 AI 面板之间的跨组件通信：通过 window 自定义事件解耦，
 * 无需逐层透传 editor 实例。事件只在浏览器端派发，SSR 阶段直接跳过。
 */

/** Alt+J：请求 AI 面板聚焦输入框。 */
export const FOCUS_AI_EVENT = "yanfield:editor-focus-ai";

/** 选区变化广播，供 AI 面板展示「已选中 N 字」等提示。 */
export const SELECTION_EVENT = "yanfield:editor-selection";

export interface SelectionEventDetail extends SelectionInfo {
  chapterId: string | null;
}

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

/** 请求 AI 面板聚焦输入框。 */
export function emitFocusAi(): void {
  if (!hasWindow()) return;
  window.dispatchEvent(new CustomEvent(FOCUS_AI_EVENT));
}

/** 广播当前选区详情。 */
export function emitSelection(detail: SelectionEventDetail): void {
  if (!hasWindow()) return;
  window.dispatchEvent(new CustomEvent<SelectionEventDetail>(SELECTION_EVENT, { detail }));
}
