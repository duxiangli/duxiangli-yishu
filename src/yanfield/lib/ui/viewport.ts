/**
 * 视口与安全区计算的统一入口（纯函数，零 DOM 依赖）。
 *
 * 键盘弹起高度沿用 visual-viewport.ts 的阈值过滤（地址栏抖动不算键盘）；
 * 这里补上「底栏 / 顶栏留白」与「键盘是否真的弹起」两个上层原语，
 * 供底部 AI 输入区、AgentReview 审阅确认栏与批改抽屉共用同一套算式。
 */
export {
  KEYBOARD_INSET_THRESHOLD,
  visualViewportKeyboardInset,
  visualViewportRect,
} from "./visual-viewport";

import { visualViewportKeyboardInset } from "./visual-viewport";

function nonNeg(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export interface KeyboardViewportState {
  /** 键盘是否真的弹起（低于阈值的抖动不算）。 */
  open: boolean;
  /** 键盘吃掉的高度（px，已取整）。 */
  inset: number;
  /** iOS 把布局视口整体上推时的偏移（px）。 */
  offsetTop: number;
  /** 实际可见高度（px）。 */
  visibleHeight: number;
  /** 布局高度（px）。 */
  layoutHeight: number;
}

export function keyboardViewportState(input: {
  layoutHeight: number;
  viewportHeight: number;
  viewportOffsetTop?: number;
  threshold?: number;
}): KeyboardViewportState {
  const inset = visualViewportKeyboardInset(input);
  return {
    open: inset > 0,
    inset,
    offsetTop: Math.round(nonNeg(input.viewportOffsetTop ?? 0)),
    visibleHeight: Math.round(nonNeg(input.viewportHeight)),
    layoutHeight: Math.round(nonNeg(input.layoutHeight)),
  };
}

/**
 * 底部固定栏留白：基础内边距、安全区与键盘高度三者取最大。
 * 键盘弹起时安全区已被键盘盖住，取最大值可避免底部叠出双份空白；
 * 键盘回弹归零后自然退回 max(基础, 安全区)。
 */
export function bottomBarPadding(input: {
  keyboardInset?: number;
  safeAreaBottom?: number;
  base?: number;
}): number {
  return Math.round(
    Math.max(nonNeg(input.base ?? 0), nonNeg(input.safeAreaBottom ?? 0), nonNeg(input.keyboardInset ?? 0)),
  );
}

/** 顶部导航栏留白：基础内边距与刘海安全区取最大。 */
export function topBarPadding(input: { safeAreaTop?: number; base?: number }): number {
  return Math.round(Math.max(nonNeg(input.base ?? 0), nonNeg(input.safeAreaTop ?? 0)));
}
/** 顶底留白统一决策：nativePadding 模式（Android Edge-to-Edge 原生已加内边距）前端只取基础留白，
 *  安全区与键盘归零交给原生层，杜绝双倍叠加；非原生模式沿用 max() 原语。 */
export interface ViewportPads {
  topPad: number;
  bottomPad: number;
  safeTop: number;
  safeBottom: number;
  keyboardInset: number;
}

export function resolveViewportPads(input: {
  nativePadding?: boolean;
  safeAreaTop?: number;
  safeAreaBottom?: number;
  keyboardInset?: number;
  topBase?: number;
  bottomBase?: number;
}): ViewportPads {
  const safeTop = nonNeg(input.safeAreaTop ?? 0);
  const safeBottom = nonNeg(input.safeAreaBottom ?? 0);
  const keyboard = nonNeg(input.keyboardInset ?? 0);
  if (input.nativePadding) {
    return {
      topPad: Math.round(nonNeg(input.topBase ?? 0)),
      bottomPad: Math.round(nonNeg(input.bottomBase ?? 10)),
      safeTop: 0,
      safeBottom: 0,
      keyboardInset: 0,
    };
  }
  return {
    topPad: topBarPadding({ safeAreaTop: safeTop, base: input.topBase }),
    bottomPad: bottomBarPadding({ keyboardInset: keyboard, safeAreaBottom: safeBottom, base: input.bottomBase ?? 10 }),
    safeTop,
    safeBottom,
    keyboardInset: keyboard,
  };
}
