"use client";

import type { CSSProperties, ReactNode } from "react";
import { Card } from "@/components/ui/kit";
import { PenLine, AlignLeft } from "lucide-react";
import type { EditorLayoutSettings } from "@/lib/editor/settings";
import { cn } from "@/lib/ui/cn";
import { useT, type Translate } from "@/lib/i18n";

/** 示例页的正文：取自《更漏亭》的自拟段落，只用来观察排版。 */
const DEMO_LINES: readonly string[] = [
  "更漏亭的铜壶停在子时三刻。陆知白伸手探了探壶壁，水还是温的。",
  "“谁动过更漏？”他把灯往前挪了半寸，檐下的影子跟着退了半步，始终不肯正面照人。",
  "石阶上留着一行湿脚印，从后门一路走到井边，再往前就断了。",
];

export interface EditorPreviewProps {
  layout: EditorLayoutSettings;
  firstLineIndent: boolean;
  proseFont: "sans" | "serif";
  lineHeight: number;
  fontSize: number;
}

function SampleSheet({ props, tr }: { props: EditorPreviewProps; tr: Translate }) {
  const { fontSize, lineHeight, proseFont, firstLineIndent, layout } = props;
  const sheetStyle = {
    letterSpacing: `${layout.editorLetterSpacing}em`,
    lineHeight,
    fontSize: `${fontSize}px`,
    fontWeight: layout.editorFontWeight,
    padding: `${layout.pagePaddingY}px ${layout.pagePaddingX}px`,
    maxWidth: layout.maxContentWidth > 0 ? `${layout.maxContentWidth}px` : "100%",
    ["--prose-size" as string]: `${fontSize}px`,
    ["--prose-leading" as string]: String(lineHeight),
    ["--prose-indent" as string]: firstLineIndent ? "2em" : "0",
  } as CSSProperties;

  return (
    <div className="mt-3 overflow-hidden rounded-2xl border border-line bg-surface-2/50 p-2.5">
      <div
        className={cn(
          "prose-paper mx-auto border border-line bg-paper-texture shadow-xs rounded-xl",
          layout.motionEnabled && "transition-all duration-200",
          proseFont === "sans" && "font-ui",
        )}
        style={sheetStyle}
      >
        <header className="space-y-0.5">
          <h2 className="font-serif text-[16px] text-ink-2">{tr("示例章节")}</h2>
          <p className="font-ui text-[10px] text-ink-3">{tr("示例文本只用于预览排版效果。")}</p>
        </header>

        {DEMO_LINES.map((text, index) => (
          <p
            key={index}
            style={{ marginBottom: index === DEMO_LINES.length - 1 ? 0 : `${layout.paragraphSpacing}px` }}
          >
            {text}
          </p>
        ))}

        {layout.showInlineHints ? (
          <aside className="mt-3 flex items-center gap-1.5 rounded-xl border-l-2 border-line bg-surface-2/60 px-2 py-1.5 font-ui text-[10px] text-ink-3">
            <span>{tr("AI 建议（示例）· 第 2 段：「退了半步」可以换得更慢")}</span>
            <AlignLeft className="size-3 shrink-0 text-ink-4" aria-hidden />
          </aside>
        ) : null}

        {layout.showStatusBar ? (
          <footer className="mt-3 flex items-center justify-between gap-3 border-t border-line/70 px-1 pt-2 font-ui text-[10px] text-ink-3">
            <span>{tr("已自动保存")}</span>
            <span>{tr("第 {number} 章 · {words} 字", { words: "1,842", number: 2 })}</span>
          </footer>
        ) : null}
      </div>
    </div>
  );
}

function SpecList({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11.5px]">
      {rows.map(([name, value]) => (
        <div key={name} className="flex items-center justify-between gap-2">
          <dt className="text-ink-3">{name}</dt>
          <dd className="font-mono text-ink-2">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function EditorPreview(props: EditorPreviewProps) {
  const tr = useT();
  const { fontSize, lineHeight, layout, firstLineIndent } = props;

  const metrics: Array<[string, ReactNode]> = [
    [tr("字重"), layout.editorFontWeight],
    [tr("字号"), `${fontSize}px`],
    [tr("行高"), lineHeight.toFixed(2)],
    [tr("段落间距"), `${layout.paragraphSpacing}px`],
    [tr("字间距"), `${Number(layout.editorLetterSpacing.toFixed(3))}em`],
    [tr("首行缩进"), firstLineIndent ? tr("开") : tr("关")],
    [tr("页边距"), `${layout.pagePaddingX} / ${layout.pagePaddingY}px`],
    [tr("最大行宽"), layout.maxContentWidth === 0 ? tr("自适应") : `${layout.maxContentWidth}px`],
  ];

  return (
    <div className="space-y-3.5">
      <Card className="p-4">
        <header className="flex items-center gap-1.5">
          <PenLine className="size-3.5 text-ink-3" aria-hidden />
          <h3 className="text-[13px] font-medium text-ink">{tr("实时预览")}</h3>
        </header>
        <p className="mt-1 text-[11px] leading-5 text-ink-4">
          {tr("按当前字号、行高、字重与页面留白渲染，改完立即可见。")}
        </p>
        <SampleSheet props={props} tr={tr} />
      </Card>

      <Card className="p-4">
        <h3 className="font-medium text-[13px] text-ink-2">{tr("当前排版")}</h3>
        <SpecList rows={metrics} />
      </Card>
    </div>
  );
}
