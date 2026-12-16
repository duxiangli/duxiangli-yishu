"use client";

/**
 * UI 原语 · 展示与导航：Card / Badge / Kbd / Spinner / Skeleton / Progress /
 * EmptyState / Tabs / Segmented / Tooltip / Markdown（安全轻量渲染）。
 */
import * as React from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";

export function Card({ children, className, padded = true, hover = false, as: Tag = "div", ...rest }: {
  children: React.ReactNode; className?: string; padded?: boolean; hover?: boolean; as?: React.ElementType;
} & React.HTMLAttributes<HTMLElement>) {
  return (
    <Tag {...rest} className={cn("rounded-lg border border-line bg-surface shadow-xs", padded && "p-4",
      hover && "transition-all duration-200 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-card", className)}>
      {children}
    </Tag>
  );
}

export type BadgeTone = "default" | "accent" | "jade" | "gold" | "danger" | "success";
const BADGE_TONE: Record<BadgeTone, string> = {
  default: "bg-surface-2 text-ink-2 border-line", accent: "bg-accent-soft text-accent border-accent/20",
  jade: "bg-jade-soft text-jade border-jade/20", gold: "bg-gold-soft text-gold border-gold/25",
  danger: "bg-danger/10 text-danger border-danger/20", success: "bg-success/10 text-success border-success/20",
};
const BADGE_BASE = "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4";
export function Badge({ tone = "default", children, className }: { tone?: BadgeTone; children: React.ReactNode; className?: string }) {
  return <span className={cn(BADGE_BASE, BADGE_TONE[tone], className)}>{children}</span>;
}

export function Kbd({ children }: { children: React.ReactNode }) { return <kbd className="kbd">{children}</kbd>; }

const SPINNER_SIZE = { sm: "size-3.5", md: "size-4", lg: "size-6" } as const;
export function Spinner({ size = "md", className }: { size?: "sm" | "md" | "lg"; className?: string }) {
  const tr = useT();
  return <Loader2 aria-label={tr("加载中")} className={cn("animate-spin text-ink-3", SPINNER_SIZE[size], className)} />;
}
export function Skeleton({ className }: { className?: string }) { return <div className={cn("skeleton-shimmer rounded-md", className)} />; }

const PROGRESS_TONE = { accent: "bg-accent", jade: "bg-jade", gold: "bg-gold" } as const;
export function Progress({ value, max = 100, className, tone = "accent" }: { value: number; max?: number; className?: string; tone?: "accent" | "jade" | "gold" }) {
  const percent = max <= 0 ? 0 : Math.min(100, Math.max(0, (value / max) * 100));
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-surface-2", className)}>
      <div className={cn("h-full rounded-full transition-all duration-500", PROGRESS_TONE[tone])} style={{ width: `${percent}%` }} />
    </div>
  );
}

export function EmptyState({ icon, title, description, action, className }: {
  icon?: React.ReactNode; title: React.ReactNode; description?: React.ReactNode; action?: React.ReactNode; className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center px-6 py-14 text-center", className)}>
      {icon ? <div className="mb-4 flex size-12 items-center justify-center rounded-xl border border-line bg-surface text-ink-3">{icon}</div> : null}
      <h3 className="text-[15px] font-semibold text-ink">{title}</h3>
      {description ? <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-ink-3">{description}</p> : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

export interface TabItem { value: string; label: React.ReactNode; icon?: React.ReactNode; count?: number; }
export function Tabs({ tabs, value, onChange, className }: { tabs: TabItem[]; value: string; onChange: (value: string) => void; className?: string }) {
  return (
    <div className={cn("flex items-center gap-1 border-b border-line", className)} role="tablist">
      {tabs.map((tab) => {
        const on = tab.value === value;
        return (
          <button key={tab.value} type="button" role="tab" aria-selected={on} onClick={() => onChange(tab.value)}
            className={cn("relative -mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-[13px] transition-colors duration-150",
              on ? "border-accent font-medium text-ink" : "border-transparent text-ink-3 hover:text-ink-2")}>
            {tab.icon}{tab.label}{typeof tab.count === "number" ? <span className="text-[11px] tabular-nums text-ink-4">{tab.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

export function Segmented({ options, value, onChange, size = "md", className }: {
  options: { value: string; label: React.ReactNode; icon?: React.ReactNode }[]; value: string; onChange: (value: string) => void; size?: "sm" | "md"; className?: string;
}) {
  const pad = size === "sm" ? "px-2 py-1 text-[12px]" : "px-3 py-1.5 text-[13px]";
  return (
    <div className={cn("inline-flex items-center gap-0.5 rounded-md border border-line bg-surface-2 p-0.5", className)}>
      {options.map((opt) => (
        <button key={opt.value} type="button" onClick={() => onChange(opt.value)}
          className={cn("inline-flex items-center gap-1.5 rounded-sm font-medium transition-all duration-150", pad, value === opt.value ? "bg-surface text-ink shadow-xs" : "text-ink-3 hover:text-ink-2")}>
          {opt.icon}{opt.label}
        </button>
      ))}
    </div>
  );
}

function tooltipSide(side: "top" | "bottom" | "left" | "right", align: "center" | "start" | "end"): string {
  if (side === "bottom") return align === "end" ? "right-0 top-full mt-2" : align === "start" ? "left-0 top-full mt-2" : "left-1/2 top-full mt-2 -translate-x-1/2";
  if (side === "top") return align === "end" ? "bottom-full right-0 mb-2" : align === "start" ? "bottom-full left-0 mb-2" : "bottom-full left-1/2 mb-2 -translate-x-1/2";
  return side === "left" ? "right-full top-1/2 mr-2 -translate-y-1/2" : "left-full top-1/2 ml-2 -translate-y-1/2";
}

export function Tooltip({ label, children, side = "top", align = "center", multiline = false }: {
  label: React.ReactNode; children: React.ReactNode; side?: "top" | "bottom" | "left" | "right"; align?: "center" | "start" | "end"; multiline?: boolean;
}) {
  const child = React.isValidElement<{ title?: string }>(children) ? React.cloneElement(children, { title: undefined }) : children;
  const tipShape = multiline ? "w-64 max-w-[min(16rem,calc(100vw-3rem))] whitespace-normal text-left leading-relaxed" : "whitespace-nowrap";
  return (
    <span className="group/tooltip relative inline-flex">
      {child}
      <span role="tooltip" className={cn("pointer-events-none absolute z-[80] hidden rounded-md border border-line bg-surface px-2.5 py-1.5 text-[11px] text-ink-2 shadow-float group-hover/tooltip:block group-focus-within/tooltip:block", tipShape, tooltipSide(side, align))}>
        {label}
      </span>
    </span>
  );
}

/* ------------------------------ Markdown（安全轻量渲染） ------------------------------ */

const INLINE_TOKEN = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\((https?:\/\/[^\s)]+)\))/g;
const LINK_TOKEN = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;
const ORDERED_ITEM = /^\s*(\d+)[.)]\s+(.*)$/;
const BULLET_ITEM = /^\s*[-*+]\s+(.*)$/;
const HEADING_LINE = /^(#{1,4})\s+(.*)$/;
const RULE_LINE = /^(-{3,}|\*{3,})$/;

function inlineNodes(source: string, prefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let seq = 0;
  // React 会自行转义文本与属性；预先转义反而会把实体按字面显示出来
  for (const match of source.matchAll(INLINE_TOKEN)) {
    const at = match.index ?? 0;
    if (at > cursor) nodes.push(source.slice(cursor, at));
    const raw = match[0];
    const key = `${prefix}-${seq++}`;
    if (raw.startsWith("**")) nodes.push(<strong key={key}>{raw.slice(2, -2)}</strong>);
    else if (raw.startsWith("*")) nodes.push(<em key={key}>{raw.slice(1, -1)}</em>);
    else if (raw.startsWith("`")) nodes.push(<code key={key} className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[0.9em]">{raw.slice(1, -1)}</code>);
    else {
      const link = LINK_TOKEN.exec(raw);
      if (link) nodes.push(<a key={key} href={link[2]} target="_blank" rel="noreferrer noopener" className="text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent">{link[1]}</a>);
      else nodes.push(raw);
    }
    cursor = at + raw.length;
  }
  if (cursor < source.length) nodes.push(source.slice(cursor));
  return nodes;
}

const splitRow = (line: string): string[] => line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
const headingSize = (level: number): string => (level === 1 ? "mt-3 mb-2 text-[17px] font-semibold" : level === 2 ? "mt-3 mb-1.5 text-[15px] font-semibold" : "mt-2.5 mb-1 text-[14px] font-semibold");

/** 安全 Markdown 渲染：不渲染原始 HTML，仅支持常用语法 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks = React.useMemo<React.ReactNode[]>(() => {
    const sourceLines = (text ?? "").replace(/\r\n/g, "\n").split("\n");
    const out: React.ReactNode[] = [];
    let listBuffer: { ordered: boolean; values: string[] } | null = null;
    let fenceBuffer: { lang: string; body: string[] } | null = null;
    let seq = 0;

    const flushList = () => {
      if (!listBuffer) return;
      const items = listBuffer.values.map((value, i) => <li key={i}>{inlineNodes(value, `li-${seq}-${i}`)}</li>);
      if (listBuffer.ordered) out.push(<ol key={`ol-${seq++}`} className="my-2 list-decimal space-y-1 pl-5">{items}</ol>);
      else out.push(<ul key={`ul-${seq++}`} className="my-2 list-disc space-y-1 pl-5">{items}</ul>);
      listBuffer = null;
    };
    const flushFence = () => {
      if (!fenceBuffer) return;
      out.push(<pre key={`pre-${seq++}`} className="my-2 overflow-x-auto rounded-md border border-line bg-surface-2 p-3 font-mono text-[12.5px] leading-relaxed text-ink-2"><code>{fenceBuffer.body.join("\n")}</code></pre>);
      fenceBuffer = null;
    };
    const pushTable = (headerLine: string, startRow: number): number => {
      const header = splitRow(headerLine);
      const bodyRows: string[][] = [];
      let cursor = startRow;
      while (cursor < sourceLines.length) {
        const rowLine = sourceLines[cursor];
        if (!rowLine.trim() || !rowLine.includes("|")) break;
        bodyRows.push(splitRow(rowLine));
        cursor += 1;
      }
      const tableId = seq++;
      out.push(
        <div key={`table-wrap-${tableId}`} className="my-2 overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12.5px] leading-relaxed">
            <thead className="bg-surface-2 text-ink-3">
              <tr>{header.map((cell, cellIndex) => <th key={cellIndex} className="border border-line px-2 py-1 font-medium">{inlineNodes(cell, `th-${tableId}-${cellIndex}`)}</th>)}</tr>
            </thead>
            <tbody>
              {bodyRows.map((row, rowIndex) => (
                <tr key={rowIndex} className="align-top">
                  {header.map((_, cellIndex) => <td key={cellIndex} className="border border-line px-2 py-1 text-ink-2">{inlineNodes(row[cellIndex] ?? "", `td-${tableId}-${rowIndex}-${cellIndex}`)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      return cursor;
    };

    for (let i = 0; i < sourceLines.length; i += 1) {
      const raw = sourceLines[i];
      const line = raw.replace(/\s+$/, "");
      if (fenceBuffer) {
        if (line.trim().startsWith("```")) flushFence();
        else fenceBuffer.body.push(raw);
        continue;
      }
      if (line.trim().startsWith("```")) { flushList(); fenceBuffer = { lang: line.trim().slice(3), body: [] }; continue; }
      if (!line.trim()) { flushList(); continue; }
      if (line.includes("|") && TABLE_DIVIDER.test(sourceLines[i + 1] ?? "")) { flushList(); i = pushTable(line, i + 2) - 1; continue; }
      const heading = HEADING_LINE.exec(line);
      if (heading) {
        flushList();
        const depth = heading[1].length;
        out.push(React.createElement(`h${Math.min(4, depth + 1)}`, { key: `h-${seq++}`, className: `font-ui text-ink ${headingSize(depth)}` }, inlineNodes(heading[2], `h-${seq}-${depth}`)));
        continue;
      }
      if (RULE_LINE.test(line.trim())) { flushList(); out.push(<hr key={`hr-${seq++}`} className="my-3 border-line" />); continue; }
      if (line.trim().startsWith("> ")) {
        flushList();
        out.push(<blockquote key={`bq-${seq++}`} className="my-2 border-l-2 border-accent/40 pl-3 text-[13px] leading-relaxed text-ink-2">{inlineNodes(line.trim().slice(2), `bq-${seq}`)}</blockquote>);
        continue;
      }
      const ordered = ORDERED_ITEM.exec(line);
      if (ordered) {
        if (!listBuffer || !listBuffer.ordered) { flushList(); listBuffer = { ordered: true, values: [] }; }
        listBuffer.values.push(ordered[2]);
        continue;
      }
      const bullet = BULLET_ITEM.exec(line);
      if (bullet) {
        if (!listBuffer || listBuffer.ordered) { flushList(); listBuffer = { ordered: false, values: [] }; }
        listBuffer.values.push(bullet[1]);
        continue;
      }
      flushList();
      out.push(<p key={`p-${seq++}`} className="my-1.5 text-[13.5px] leading-[1.85] text-ink-2">{inlineNodes(line, `p-${seq}`)}</p>);
    }
    flushList();
    flushFence();
    return out;
  }, [text]);
  return <div className={cn("markdown-body", className)}>{blocks}</div>;
}
