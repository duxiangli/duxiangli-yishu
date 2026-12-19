"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";

type CardOwnProps = {
  as?: React.ElementType;
  hover?: boolean;
  padded?: boolean;
  className?: string;
  children: React.ReactNode;
};

export function Card({ children, className, padded = true, hover = false, as: Tag = "div", ...rest }: CardOwnProps & React.HTMLAttributes<HTMLElement>) {
  const surface = cn(
    "bg-surface shadow-xs border border-line rounded-lg",
    hover && "transition-all duration-200 hover:shadow-card hover:border-line-strong hover:-translate-y-0.5",
    padded && "p-4",
    className,
  );
  return <Tag {...rest} className={surface}>{children}</Tag>;
}

export type BadgeTone = "default" | "accent" | "jade" | "gold" | "danger" | "success";

const BADGE_PALETTE: Record<BadgeTone, string> = {
  success: "bg-success/10 text-success border-success/20",
  danger: "bg-danger/10 text-danger border-danger/20",
  gold: "bg-gold-soft text-gold border-gold/25",
  jade: "bg-jade-soft text-jade border-jade/20",
  accent: "bg-accent-soft text-accent border-accent/20",
  default: "bg-surface-2 text-ink-2 border-line",
};

const BADGE_BASE = "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4 gap-1";

export function Badge({ tone = "default", children, className }: { children: React.ReactNode; className?: string; tone?: BadgeTone }) {
  return <span className={cn(BADGE_BASE, BADGE_PALETTE[tone], className)}>{children}</span>;
}

export function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

const SPINNER_SIZES = { sm: "size-3.5", md: "size-4", lg: "size-6" } as const;

export function Spinner({ size = "md", className }: { className?: string; size?: "sm" | "md" | "lg" }) {
  const tr = useT();
  return <Loader2 aria-label={tr("加载中")} className={cn("text-ink-3 animate-spin", SPINNER_SIZES[size], className)} />;
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("rounded-md skeleton-shimmer", className)} />;
}

const PROGRESS_COLORS = { accent: "bg-accent", jade: "bg-jade", gold: "bg-gold" } as const;

function progressWidth(value: number, max: number): string {
  if (max <= 0) return "0%";
  const ratio = (value / max) * 100;
  return `${Math.min(100, Math.max(0, ratio))}%`;
}

export function Progress({ value, max = 100, className, tone = "accent" }: { className?: string; max?: number; tone?: "accent" | "jade" | "gold"; value: number }) {
  return (
    <div className={cn("bg-surface-2 overflow-hidden rounded-full h-1.5 w-full", className)}>
      <div className={cn("transition-all duration-500 rounded-full h-full", PROGRESS_COLORS[tone])} style={{ width: progressWidth(value, max) }} />
    </div>
  );
}

export function EmptyState({ icon, title, description, action, className }: {
  action?: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  title: React.ReactNode;
  className?: string;
}) {
  const badge = icon ? (
    <div className="flex size-12 items-center justify-center rounded-xl border bg-surface border-line text-ink-3 mb-4">{icon}</div>
  ) : null;
  const hint = description ? <p className="text-[13px] leading-relaxed text-ink-3 mt-1.5 max-w-sm">{description}</p> : null;
  const footer = action ? <div className="mt-5">{action}</div> : null;
  return (
    <div className={cn("flex flex-col items-center justify-center px-6 py-14 text-center", className)}>
      {badge}
      <h3 className="text-[15px] font-semibold text-ink">{title}</h3>
      {hint}
      {footer}
    </div>
  );
}

export type TabItem = {
  count?: number;
  icon?: React.ReactNode;
  label: React.ReactNode;
  value: string;
};

type TabsProps = {
  className?: string;
  onChange: (value: string) => void;
  tabs: TabItem[];
  value: string;
};

export function Tabs(props: TabsProps) {
  const { tabs, value, onChange, className } = props;
  return (
    <div role="tablist" className={cn("items-center gap-1 border-b border-line flex", className)}>
      {tabs.map((tab) => {
        const active = value === tab.value;
        const badge = typeof tab.count === "number" ? <span className="text-ink-4 tabular-nums text-[11px]">{tab.count}</span> : null;
        const itemClass = cn(
          "relative -mb-px inline-flex items-center gap-1.5 py-2 px-3 text-[13px] border-b-2 transition-colors duration-150",
          active ? "font-medium text-ink border-accent" : "text-ink-3 hover:text-ink-2 border-transparent",
        );
        return (
          <button
            key={tab.value}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.value)}
            className={itemClass}
            type="button"
          >
            {tab.icon}
            {tab.label}
            {badge}
          </button>
        );
      })}
    </div>
  );
}

export function Segmented({ options, value, onChange, size = "md", className }: {
  className?: string;
  onChange: (value: string) => void;
  options: { icon?: React.ReactNode; label: React.ReactNode; value: string }[];
  size?: "sm" | "md";
  value: string;
}) {
  const padding = size === "sm" ? "text-[12px] px-2 py-1" : "text-[13px] px-3 py-1.5";
  return (
    <div className={cn("inline-flex items-center gap-0.5 rounded-md bg-surface-2 border border-line p-0.5", className)}>
      {options.map((choice) => {
        const selected = value === choice.value;
        const choiceClass = cn(
          "inline-flex items-center gap-1.5 font-medium rounded-sm transition-all duration-150",
          padding,
          selected ? "bg-surface text-ink shadow-xs" : "text-ink-3 hover:text-ink-2",
        );
        return (
          <button
            key={choice.value}
            onClick={() => onChange(choice.value)}
            className={choiceClass}
            type="button"
          >
            {choice.icon}
            {choice.label}
          </button>
        );
      })}
    </div>
  );
}

const TIP_SIDE_CLASSES: Record<string, string> = {
  "bottom-center": "left-1/2 top-full mt-2 -translate-x-1/2",
  "bottom-start": "left-0 top-full mt-2",
  "bottom-end": "right-0 top-full mt-2",
  "top-center": "bottom-full left-1/2 mb-2 -translate-x-1/2",
  "top-start": "bottom-full left-0 mb-2",
  "top-end": "bottom-full right-0 mb-2",
  "left-center": "right-full top-1/2 mr-2 -translate-y-1/2",
  "left-start": "right-full top-0 mr-2",
  "left-end": "right-full bottom-0 mr-2",
  "right-center": "left-full top-1/2 ml-2 -translate-y-1/2",
  "right-start": "left-full top-0 ml-2",
  "right-end": "left-full bottom-0 ml-2",
};

export function Tooltip({ label, children, side = "top", align = "center", multiline = false }: {
  align?: "center" | "start" | "end";
  children: React.ReactNode;
  label: React.ReactNode;
  multiline?: boolean;
  side?: "top" | "bottom" | "left" | "right";
}) {
  const trigger = React.isValidElement<{ title?: string }>(children) ? React.cloneElement(children, { title: undefined }) : children;
  const bubbleWidth = multiline
    ? "w-64 max-w-[min(16rem,calc(100vw-3rem))] whitespace-normal text-left leading-relaxed"
    : "whitespace-nowrap";
  return (
    <span className="group/tooltip relative inline-flex">
      {trigger}
      <span
        role="tooltip"
        className={cn(
          "hidden absolute pointer-events-none z-[80] rounded-md bg-surface border border-line px-2.5 py-1.5 shadow-float text-[11px] text-ink-2 group-hover/tooltip:block group-focus-within/tooltip:block",
          bubbleWidth,
          TIP_SIDE_CLASSES[`${side}-${align}`],
        )}
      >
        {label}
      </span>
    </span>
  );
}

/* ------------------------------ Markdown（安全轻量渲染） ------------------------------ */

const INLINE_PATTERN = /(\*\*(?:[^*])+\*\*|\*(?:[^*])+\*|`(?:[^`])+`|\[[^\]]+\]\((https?:\/\/[^\s)]+)\))/g;
const LINK_PATTERN = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/;
function isTableSeparator(line: string): boolean {
  const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|");
  if (cells.length < 2) return false;
  return cells.every((cell) => /^\s*:?-{2,}:?\s*$/.test(cell));
}
const NUMBERED_LINE = /^\s*(\d+)[.)]\s+(.*)$/;
const DASHED_LINE = /^\s*[-*+]\s+(.*)$/;
const HASH_LINE = /^(#{1,4})\s+(.*)$/;
const DIVIDER_LINE = /^(-{3,}|\*{3,})$/;

function inlineChildren(source: string, scope: string): React.ReactNode[] {
  const output: React.ReactNode[] = [];
  let readAt = 0;
  let serial = 0;
  // React 自身会转义文本与属性；这里保持原始字符，不再做二次实体转换。
  for (const found of source.matchAll(INLINE_PATTERN)) {
    const start = found.index ?? 0;
    if (start > readAt) output.push(source.slice(readAt, start));
    const token = found[0];
    const id = `${scope}#${serial++}`;
    if (token.startsWith("**")) {
      output.push(<strong key={id}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("`")) {
      output.push(<code key={id} className="rounded bg-surface-2 font-mono px-1 py-0.5 text-[0.9em]">{token.slice(1, -1)}</code>);
    } else if (token.startsWith("*")) {
      output.push(<em key={id}>{token.slice(1, -1)}</em>);
    } else {
      const link = LINK_PATTERN.exec(token);
      output.push(link
        ? (
          <a key={id} href={link[2]} target="_blank" rel="noreferrer noopener" className="underline text-accent decoration-accent/40 underline-offset-2 hover:decoration-accent">
            {link[1]}
          </a>
        )
        : token);
    }
    readAt = start + token.length;
  }
  if (readAt < source.length) output.push(source.slice(readAt));
  return output;
}

function splitCells(rawLine: string): string[] {
  let body = rawLine.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|")) body = body.slice(0, -1);
  return body.split(/(?<!\\)\|/).map((cell) => cell.trim().split("\\|").join("|"));
}

function headingClass(depth: number): string {
  if (depth <= 1) return "font-semibold text-[17px] mt-3 mb-2";
  if (depth === 2) return "font-semibold text-[15px] mt-3 mb-1.5";
  return "font-semibold text-[14px] mt-2.5 mb-1";
}

function parseMarkdown(text: string): React.ReactNode[] {
  const lines = (text || "").replace(/\r\n/g, "\n").split("\n");
  const nodes: React.ReactNode[] = [];
  let sequence = 0;
  let list: { ordered: boolean; rows: string[] } | null = null;
  let fence: { body: string[] } | null = null;

  const flushList = () => {
    if (!list) return;
    const entries = list.rows.map((row, index) => <li key={index}>{inlineChildren(row, `li:${sequence}:${index}`)}</li>);
    if (list.ordered) nodes.push(<ol key={`ol:${sequence++}`} className="list-decimal my-2 pl-5 space-y-1">{entries}</ol>);
    else nodes.push(<ul key={`ul:${sequence++}`} className="list-disc my-2 pl-5 space-y-1">{entries}</ul>);
    list = null;
  };

  const flushFence = () => {
    if (!fence) return;
    nodes.push(
      <pre key={`pre:${sequence++}`} className="my-2 overflow-x-auto rounded-md border bg-surface-2 p-3 font-mono text-ink-2 border-line text-[12.5px] leading-relaxed">
        <code>{fence.body.join("\n")}</code>
      </pre>,
    );
    fence = null;
  };

  const consumeTable = (headerLine: string, bodyStart: number): number => {
    const columns = splitCells(headerLine);
    const rows: string[][] = [];
    let index = bodyStart;
    while (index < lines.length) {
      const candidate = lines[index];
      if (!candidate.trim() || !candidate.includes("|")) break;
      rows.push(splitCells(candidate));
      index += 1;
    }
    const tableKey = sequence++;
    nodes.push(
      <div key={`table:${tableKey}`} className="overflow-x-auto my-2">
        <table className="border-collapse w-full text-left text-[12.5px] leading-relaxed">
          <thead className="text-ink-3 bg-surface-2">
            <tr>
              {columns.map((cell, columnIndex) => (
                <th key={columnIndex} className="border border-line px-2 py-1 font-medium">{inlineChildren(cell, `th:${tableKey}:${columnIndex}`)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={rowIndex} className="align-top">
                {columns.map((_, columnIndex) => (
                  <td key={columnIndex} className="border border-line px-2 py-1 text-ink-2">
                    {inlineChildren(row[columnIndex] ?? "", `td:${tableKey}:${rowIndex}:${columnIndex}`)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>,
    );
    return index;
  };

  for (let lineNo = 0; lineNo < lines.length; lineNo += 1) {
    const rawLine = lines[lineNo];
    const trimmedLine = rawLine.replace(/\s+$/, "");
    const clean = trimmedLine.trim();

    if (fence) {
      if (clean.startsWith("```")) flushFence();
      else fence.body.push(rawLine);
      continue;
    }
    if (clean.startsWith("```")) {
      flushList();
      fence = { body: [] };
      continue;
    }
    if (!clean) {
      flushList();
      continue;
    }
    const nextLine = lines[lineNo + 1] ?? "";
    if (clean.includes("|") && isTableSeparator(nextLine)) {
      flushList();
      lineNo = consumeTable(trimmedLine, lineNo + 2) - 1;
      continue;
    }
    const heading = HASH_LINE.exec(trimmedLine);
    if (heading) {
      flushList();
      const depth = heading[1].length;
      nodes.push(React.createElement(
        `h${Math.min(4, depth + 1)}`,
        { key: `heading:${sequence++}`, className: `font-ui text-ink ${headingClass(depth)}` },
        inlineChildren(heading[2], `h:${depth}:${lineNo}`),
      ));
      continue;
    }
    if (DIVIDER_LINE.test(clean)) {
      flushList();
      nodes.push(<hr key={`rule:${sequence++}`} className="my-3 border-line" />);
      continue;
    }
    if (clean.startsWith("> ")) {
      flushList();
      nodes.push(
        <blockquote key={`quote:${sequence++}`} className="border-l-2 border-accent/40 leading-relaxed my-2 pl-3 text-ink-2 text-[13px]">
          {inlineChildren(clean.slice(2), `bq:${lineNo}`)}
        </blockquote>,
      );
      continue;
    }
    const numbered = NUMBERED_LINE.exec(trimmedLine);
    if (numbered) {
      if (!list || !list.ordered) {
        flushList();
        list = { ordered: true, rows: [] };
      }
      list.rows.push(numbered[2]);
      continue;
    }
    const dashed = DASHED_LINE.exec(trimmedLine);
    if (dashed) {
      if (!list || list.ordered) {
        flushList();
        list = { ordered: false, rows: [] };
      }
      list.rows.push(dashed[1]);
      continue;
    }
    flushList();
    nodes.push(
      <p key={`para:${sequence++}`} className="leading-[1.85] my-1.5 text-ink-2 text-[13.5px]">
        {inlineChildren(trimmedLine, `p:${lineNo}`)}
      </p>,
    );
  }
  flushList();
  flushFence();
  return nodes;
}

/** 安全 Markdown 渲染：不渲染原始 HTML，仅支持常用语法 */
export function Markdown({ text, className }: { className?: string; text: string }) {
  const blocks = React.useMemo(() => parseMarkdown(text), [text]);
  return <div className={cn("markdown-body", className)}>{blocks}</div>;
}
