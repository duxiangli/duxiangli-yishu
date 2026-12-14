/**
 * 剪贴板：优先现代 Clipboard API（要求安全上下文），
 * 局域网 HTTP 等非安全上下文则退回隐藏 textarea + execCommand。
 *
 * 回退路径会临时夺走焦点与选区，因此无论成功失败都要还原：
 * 焦点回到原元素、原有选区逐段恢复、临时节点立即移除。
 */

function activeElement(): HTMLElement | null {
  return (document.activeElement as HTMLElement | null) ?? null;
}

async function writeWithClipboardApi(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** 保存当前选区快照，返回恢复函数（无选区时为空操作）。 */
function snapshotSelection(): () => void {
  const selection = typeof window === "undefined" ? null : window.getSelection();
  if (!selection) return () => undefined;
  const ranges = Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange());
  return () => {
    selection.removeAllRanges();
    for (const range of ranges) selection.addRange(range);
  };
}

function writeWithSelectionFallback(text: string): void {
  const previousFocus = activeElement();
  const restoreSelection = snapshotSelection();
  const area = document.createElement("textarea");
  area.value = text;
  area.style.cssText = "position:fixed;left:-9999px;top:0;";
  document.body.appendChild(area);
  try {
    area.focus();
    area.select();
    if (!document.execCommand("copy")) throw new Error("复制失败");
  } finally {
    area.remove();
    previousFocus?.focus();
    restoreSelection();
  }
}

export async function copyText(text: string): Promise<void> {
  if (await writeWithClipboardApi(text)) return;
  writeWithSelectionFallback(text);
}
