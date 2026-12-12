/**
 * 浮层登记表：让安卓返回键知道「当前最上面有没有抽屉 / 弹窗可以先关」。
 *
 * 纯内存、无 React 依赖；组件挂载时登记、卸载时注销，返回键只关最上面那一个。
 */

export type OverlayKind = "sheet" | "dialog";

interface OverlayEntry {
  kind: OverlayKind;
  close: () => void;
  order: number;
}

let entries: OverlayEntry[] = [];
let counter = 0;

/** 登记一个打开的浮层，返回注销函数。 */
export function registerOverlay(kind: OverlayKind, close: () => void): () => void {
  const entry: OverlayEntry = { kind, close, order: ++counter };
  entries = [...entries, entry];
  return () => {
    entries = entries.filter((item) => item !== entry);
  };
}

/** 最上面的浮层（后登记的更靠上）。 */
export function topOverlay(): { kind: OverlayKind; close: () => void } | null {
  if (entries.length === 0) return null;
  const top = entries.reduce((best, item) => (item.order > best.order ? item : best), entries[0]);
  return { kind: top.kind, close: top.close };
}

export function overlayCount(kind?: OverlayKind): number {
  return kind ? entries.filter((item) => item.kind === kind).length : entries.length;
}

/** 仅供测试：清空登记表。 */
export function resetOverlayRegistry(): void {
  entries = [];
  counter = 0;
}
