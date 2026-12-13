/**
 * 安卓系统返回键优先级状态机（纯逻辑）。
 *
 * 优先级：先关抽屉（Bottom Sheet / 侧边抽屉）→ 再关弹窗 → 再回退应用内路由 →
 * 根页面 2 秒内连按两次才退出 App，防止误触丢焦点。
 */

export const EXIT_CONFIRM_WINDOW_MS = 2000;

export type BackTarget = "sheet" | "dialog" | "route" | "exit-confirm" | "exit";

export interface BackState {
  sheetOpen: boolean;
  dialogOpen: boolean;
  canGoBack: boolean;
  /** 是否处于书架根页；根页才走双击退出，子页（含空历史栈）一律回上一页。 */
  atRoot: boolean;
  /** 上一次在根页面按下返回键的时间戳；null 表示没有待确认的退出。 */
  lastExitPromptAt: number | null;
}

export interface BackDecision {
  target: BackTarget;
  /** 处理完这次按键后的待确认时间戳（只有 exit-confirm 会写入）。 */
  nextLastExitPromptAt: number | null;
}

export function createBackState(): BackState {
  return { sheetOpen: false, dialogOpen: false, canGoBack: false, atRoot: false, lastExitPromptAt: null };
}

/** 解析一次返回键按下：返回要执行的动作与新的待确认时间戳（不产生副作用）。 */
export function resolveBackPress(state: BackState, nowMs: number): BackDecision {
  if (state.sheetOpen) return { target: "sheet", nextLastExitPromptAt: null };
  if (state.dialogOpen) return { target: "dialog", nextLastExitPromptAt: null };
  if (!state.atRoot) return { target: "route", nextLastExitPromptAt: null };
  const last = state.lastExitPromptAt;
  const elapsed = last === null ? Number.POSITIVE_INFINITY : nowMs - last;
  if (elapsed >= 0 && elapsed <= EXIT_CONFIRM_WINDOW_MS) {
    return { target: "exit", nextLastExitPromptAt: null };
  }
  return { target: "exit-confirm", nextLastExitPromptAt: nowMs };
}
