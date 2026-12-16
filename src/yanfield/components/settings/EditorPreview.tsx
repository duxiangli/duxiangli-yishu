"use client";

import type { CSSProperties, ReactNode } from "react";
import { AlignLeft, PenLine } from "lucide-react";
import { Card } from "@/components/ui/kit";
import type { EditorLayoutSettings } from "@/lib/editor/settings";
import { useT, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";

const SAMPLE = [
  "夜雨落在长街尽头，灯影被风吹得忽明忽暗。她握紧伞柄，听见身后传来极轻的脚步声，却没有回头。",
  "“你迟到了。”少年站在檐下，雨水顺着他的剑鞘滑落，在青石板上碎成细小的光。",
  "陆知白把更漏亭的账本合上，檐下铜壶还在滴。第一页的小字被水汽洇开，只剩半个日期认得出来。",
].join("\n").split("\n");

export interface EditorPreviewProps {
  fontSize: number; lineHeight: number; proseFont: "serif" | "sans"; firstLineIndent: boolean; layout: EditorLayoutSettings;
}

function PreviewSheet({ props, tr }: { props: EditorPreviewProps; tr: Translate }) {
  const { fontSize, lineHeight, proseFont, firstLineIndent, layout } = props;
  const sheetStyle = {
    maxWidth: layout.maxContentWidth > 0 ? `${layout.maxContentWidth}px` : "100%",
    padding: `${layout.pagePaddingY}px ${layout.pagePaddingX}px`,
    ["--prose-size" as string]: `${fontSize}px`, ["--prose-leading" as string]: String(lineHeight),
    ["--prose-indent" as string]: firstLineIndent ? "2em" : "0",
    fontSize: `${fontSize}px`, lineHeight, letterSpacing: `${layout.editorLetterSpacing}em`, fontWeight: layout.editorFontWeight,
  } as CSSProperties;
  const paragraphs = SAMPLE.map((text, i) => (
    <p key={i} style={{ marginBottom: i === SAMPLE.length - 1 ? 0 : `${layout.paragraphSpacing}px` }}>{text}</p>
  ));
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-surface-2/50 p-2.5 mt-3">
      <div className={cn("prose-paper mx-auto rounded-md border border-line bg-paper-texture shadow-xs", proseFont === "sans" && "font-ui", layout.motionEnabled && "transition-all duration-200")} style={sheetStyle}>
        <h2 className="text-[17px] text-ink font-serif">{tr("示例章节")}</h2>
        <p className="font-ui text-[10.5px] text-ink-3 mt-1">{tr("以下为示例文本，用于预览字号与排版。")}</p>
        {paragraphs}
        {layout.showInlineHints ? (
          <div className="flex items-center gap-1.5 rounded-sm border-l-2 border-line bg-surface-2/60 px-2 py-1.5 font-ui text-[10.5px] text-ink-3 mt-3">
            <AlignLeft className="shrink-0 text-ink-4 size-3" aria-hidden />{tr("AI 建议（示例）· 第 2 段：可以把「碎成细小的光」换成更慢的动势")}
          </div>
        ) : null}
        {layout.showStatusBar ? (
          <div className="flex items-center justify-between gap-2 border-t border-line px-1 pt-2 font-ui text-[10.5px] text-ink-3 mt-3">
            <span>{tr("第 {number} 章 · {words} 字", { number: 2, words: "1,842" })}</span><span>{tr("已自动保存")}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function MetricList({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11.5px] mt-2.5">
      {rows.map(([name, value]) => (
        <div key={name} className="items-center justify-between gap-2 flex"><dt className="text-ink-3">{name}</dt><dd className="text-ink-2 font-mono">{value}</dd></div>
      ))}
    </dl>
  );
}

export function EditorPreview(props: EditorPreviewProps) {
  const tr = useT();
  const { fontSize, lineHeight, layout, firstLineIndent } = props;
  const metrics: [string, ReactNode][] = [
    [tr("字号"), `${fontSize}px`], [tr("行高"), lineHeight.toFixed(2)], [tr("字重"), layout.editorFontWeight],
    [tr("字间距"), `${Number(layout.editorLetterSpacing.toFixed(3))}em`], [tr("段落间距"), `${layout.paragraphSpacing}px`],
    [tr("页边距"), `${layout.pagePaddingX} / ${layout.pagePaddingY}px`],
    [tr("最大行宽"), layout.maxContentWidth === 0 ? tr("自适应") : `${layout.maxContentWidth}px`],
    [tr("首行缩进"), firstLineIndent ? tr("开") : tr("关")],
  ];
  return (
    <div className="space-y-4">
      <Card className="p-4">
        <h3 className="items-center gap-1.5 text-[13px] font-medium text-ink flex"><PenLine className="text-ink-3 size-3.5" aria-hidden />{tr("实时预览")}</h3>
        <p className="text-[11px] leading-5 text-ink-3 mt-1">{tr("按当前字号、行高、字重与页面留白渲染，改完立即可见。")}</p>
        <PreviewSheet props={props} tr={tr} />
      </Card>
      <Card className="p-4"><h3 className="font-medium text-ink text-[13px]">{tr("当前排版")}</h3><MetricList rows={metrics} /></Card>
    </div>
  );
}
