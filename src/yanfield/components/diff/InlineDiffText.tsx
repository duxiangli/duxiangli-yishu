"use client";

/**
 * 行内差异文本：把 diffInline / diffBlocks 生成的 InlineDiff[] 渲染为
 * 相同 / 新增（绿底）/ 删除（红底 + 删除线）片段；配色由 .diff-add / .diff-del 提供。
 */
import type { ReactNode } from "react";
import { useT } from "@/lib/i18n";
import type { InlineDiff } from "@/lib/diff/blocks";
import { cn } from "@/lib/ui/cn";

export interface InlineDiffTextProps { parts: InlineDiff[]; className?: string; }

const ADD_CLASS = "diff-add rounded-[2px] no-underline";
const DEL_CLASS = "diff-del rounded-[2px]";

function renderPart(part: InlineDiff, index: number): ReactNode {
  if (part.type === "add") return <ins key={index} className={ADD_CLASS}>{part.text}</ins>;
  if (part.type === "del") return <del key={index} className={DEL_CLASS}>{part.text}</del>;
  return <span key={index}>{part.text}</span>;
}

export function InlineDiffText({ parts, className }: InlineDiffTextProps) {
  const tr = useT();
  const rootClass = cn("whitespace-pre-wrap break-words", className);
  if (!parts.length) return <span className={cn("text-ink-4", className)}>{tr("（无内容）")}</span>;
  return <span className={rootClass}>{parts.map(renderPart)}</span>;
}
