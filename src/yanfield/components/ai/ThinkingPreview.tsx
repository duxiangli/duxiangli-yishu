"use client";

import * as React from "react";
import { ChevronDown, PenTool } from "lucide-react";
import { useT } from "@/lib/i18n";

function syncScrollToEnd(node: HTMLDivElement | null) {
  if (node) node.scrollTop = node.scrollHeight;
}

export function ThinkingPreview({
  text,
  active = false,
  completed = "",
  live = active,
}: {
  text: string;
  active?: boolean;
  completed?: string;
  live?: boolean;
}) {
  const tr = useT();
  const scrollerRef = React.useRef<HTMLDivElement>(null);
  const merged = [completed.trim(), text.trim()].filter((part) => part.length > 0).join("\n\n");
  const previewing = live && merged.length > 0;
  const caption = active ? (merged ? tr("思考中…") : tr("正在处理任务")) : tr("思考过程");
  const penClass = active
    ? 'motion-safe:animate-[thinking-pen_1.8s_ease-in-out_infinite] text-accent origin-bottom-left shrink-0 size-3'
    : 'shrink-0 size-3';

  React.useLayoutEffect(() => {
    syncScrollToEnd(scrollerRef.current);
  }, [merged, previewing]);

  React.useLayoutEffect(() => {
    const node = scrollerRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const watcher = new ResizeObserver(() => syncScrollToEnd(node));
    watcher.observe(node);
    return () => watcher.disconnect();
  }, [previewing]);

  if (!active && !merged) return null;

  return (
    <div className='text-ink-3 min-w-0'>
      <details className='min-w-0 group/thought'>
        <summary
          aria-disabled={!merged}
          onClick={(event) => {
            if (!merged) event.preventDefault();
          }}
          className='[&::-webkit-details-marker]:hidden aria-disabled:cursor-default focus-visible:outline-accent hover:text-ink-2 text-[11px] rounded-sm gap-1.5 items-center list-none cursor-penClass w-fit flex'
        >
          <PenTool aria-hidden className={penClass} />
          <span aria-live="polite">{caption}</span>
          {merged ? <ChevronDown aria-hidden className='group-open/thought:rotate-180 shrink-0 size-3' /> : null}
        </summary>
        {merged ? (
          <div
            ref={previewing ? scrollerRef : undefined}
            className={
              previewing
                ? '[overflow-wrap:anywhere] leading-relaxed text-[12px] pl-[18px] break-words whitespace-pre-wrap overflow-hidden max-h-[3lh] mt-1'
                : '[overflow-wrap:anywhere] leading-relaxed text-[12px] py-2 px-2.5 bg-surface-2 border-line border rounded-md break-words whitespace-pre-wrap overflow-y-auto max-h-56 mt-1 scroll-thin'
            }
          >
            {merged}
          </div>
        ) : null}
      </details>
    </div>
  );
}
