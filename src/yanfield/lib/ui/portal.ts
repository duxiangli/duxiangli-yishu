/**
 * 浮层挂载点：浮层挂在插件自己的节点上，样式与遮罩都留在 Shadow DOM 里，
 * 不铺到宿主页面（否则 `inset-0` 会盖住宿主侧栏）。
 */

let portal: HTMLElement | null = null;

/** 插件外壳启动时登记自己的挂载点；传 null 撤回。 */
export function setYanfieldPortal(next: HTMLElement | null): void {
  portal = next;
}

/** 已登记的挂载点仍挂在文档里才可用，否则退回 body（保证浮层至少能渲染）。 */
export function yanfieldPortal(): HTMLElement {
  if (portal && portal.isConnected) return portal;
  return document.body;
}

export interface PanelBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 小于此尺寸视为面板被折叠/隐藏，此时不应该拿它当浮层边界。 */
const MIN_PANEL_EDGE = 80;

/** 面板宿主元素：Shadow DOM 取 host，light DOM 下挂载点自身就是宿主。 */
export function yanfieldPanelElement(): HTMLElement | null {
  if (typeof window === "undefined") return null;
  const node = yanfieldPortal();
  if (node === document.body) return null;
  const root = node.getRootNode();
  const host = root instanceof ShadowRoot && root.host instanceof HTMLElement ? root.host : node;
  return host.isConnected ? host : null;
}

/**
 * 宿主里的插件面板所占的矩形（视口坐标）。
 * 浮层是 `position: fixed` 的，直接 `inset-0` 会铺满整个宿主窗口；
 * 以面板矩形为边界，弹窗才会在面板内居中、遮罩也不会盖住宿主侧栏。
 */
export function yanfieldPanelBounds(): PanelBounds | null {
  const host = yanfieldPanelElement();
  if (!host) return null;
  const rect = host.getBoundingClientRect();
  if (rect.width < MIN_PANEL_EDGE || rect.height < MIN_PANEL_EDGE) return null;
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}
