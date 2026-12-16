"use client";

import { Check } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";
import type { BlockChange } from "@/lib/diff/blocks";
import { InlineDiffText } from "./InlineDiffText";

/**
 * 单个 diff 块：新增 / 删除 / 修改（含行内差异）。
 * 左上角勾选框控制是否接受该块；纯展示模式隐藏勾选框。
 */
export const BLOCK_TYPE_LABEL: Record<BlockChange["type"], string> = { added: "新增", changed: "修改", removed: "删除" };

const TYPE_TONE: Record<BlockChange["type"], string> = {
  changed: "bg-gold-soft text-gold",
  added: "bg-success/10 text-success",
  removed: "bg-danger/10 text-danger",
};

const SHELL_ON = "rounded-md border transition-colors duration-150 border-line bg-surface";
const SHELL_OFF = "rounded-md border transition-colors duration-150 border-line bg-surface-2/60 opacity-60 hover:opacity-80";
const MARK_ON = "flex size-4 shrink-0 items-center justify-center rounded-sm border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20 border-accent bg-accent text-accent-ink";
const MARK_OFF = "flex size-4 shrink-0 items-center justify-center rounded-sm border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20 border-line-strong bg-surface text-transparent hover:border-accent/50";
const CHUNK = "whitespace-pre-wrap break-words rounded-sm px-1.5 py-0.5";

export interface DiffBlockViewProps {
  item: BlockChange;
  /** 从 0 开始的块序号（展示时 +1） */
  index: number;
  checked: boolean;
  onToggle: (checked: boolean) => void;
  /** 纯展示模式：不显示勾选框 */
  readOnly?: boolean;
  className?: string;
}

function Preview({ item }: { item: BlockChange }) {
  const tr = useT();
  const empty = tr("（空段落）");
  if (item.type === "added") return <div className={cn("diff-add", CHUNK)}>{item.afterText ?? empty}</div>;
  if (item.type === "removed") return <div className={cn("diff-del", CHUNK)}>{item.beforeText ?? empty}</div>;
  if (item.inline && item.inline.length > 0) return <InlineDiffText parts={item.inline} />;
  return (
    <div className="flex flex-col gap-1">
      <div className={cn("diff-del", CHUNK)}>{item.beforeText ?? ""}</div>
      <div className={cn("diff-add", CHUNK)}>{item.afterText ?? ""}</div>
    </div>
  );
}

export function DiffBlockView({ item, index, checked, onToggle, readOnly = false, className }: DiffBlockViewProps) {
  const tr = useT();
  const ordinal = index + 1;
  const chars = (item.afterText ?? item.beforeText ?? "").replace(/\s+/g, "").length;
  const head = <div className="flex items-center gap-2 border-b border-line px-2.5 py-1.5">
    {!readOnly && (
      <button type="button" role="checkbox" aria-checked={checked} aria-label={tr("接受第 {n} 块改动", { n: ordinal })}
        onClick={() => onToggle(!checked)} className={checked ? MARK_ON : MARK_OFF}><Check className="size-3" /></button>
    )}
    <span className={cn("inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[10.5px] font-medium", TYPE_TONE[item.type])}>{tr(BLOCK_TYPE_LABEL[item.type] ?? item.type)}</span>
    <span className="text-[10.5px] text-ink-4">{tr("第 {n} 块", { n: ordinal })}</span>
    <span className="ml-auto shrink-0 text-[10.5px] tabular-nums text-ink-4">{tr("{count} 字", { count: chars })}</span>
  </div>;
  return (
    <div className={cn(checked ? SHELL_ON : SHELL_OFF, className)}>
      {head}
      <div className="scroll-thin max-h-64 overflow-y-auto px-3 py-2 font-serif text-[14px] leading-[1.95] text-ink-2"><Preview item={item} /></div>
    </div>
  );
}
