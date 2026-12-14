/**
 * Shadow DOM 里的「点击外部」判定。
 *
 * 界面整体挂在 shadow root 内，挂在 `document` 上的 mousedown / pointerdown
 * 拿到的是跨过 shadow 边界后被重定向的事件——`event.target` 会变成 shadow host，
 * 于是 `ref.current.contains(event.target)` 恒为 false，点菜单里的选项也会被判成「点了外部」。
 *
 * `composedPath()` 保留事件在 shadow 树中的真实路径，优先用它；
 * 路径为空（合成事件、老浏览器）时退回 `contains`。
 */
export function isInsideComposedPath(event: Event, nodes: Array<Element | null | undefined>): boolean {
  const targets = nodes.filter((node): node is Element => Boolean(node));
  if (targets.length === 0) return false;

  const path = typeof event.composedPath === "function" ? event.composedPath() : [];
  if (path.length > 0) return targets.some((node) => path.includes(node));

  const target = event.target as Node | null;
  if (!target) return false;
  return targets.some((node) => node.contains(target));
}
