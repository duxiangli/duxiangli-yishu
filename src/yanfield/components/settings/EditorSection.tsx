"use client";

import type { ReactNode } from "react";
import { Wand2, Type, RotateCcw, LayoutTemplate, Eye } from "lucide-react";
import { Select, Slider, Switch, Button, useToast, Card } from "@/components/ui/kit";
import { DEFAULT_EDITOR_LAYOUT, EDITOR_FONT_WEIGHTS, readEditorLayoutSettings, type EditorLayoutSettings } from "@/lib/editor/settings";
import { type AppSettings, DEFAULT_APP_SETTINGS } from "@/lib/types";
import { useT, type Translate } from "@/lib/i18n";
import { applySurfaceDataset } from "@/lib/ui/theme";
import { EditorPreview } from "./EditorPreview";

export type EditorLayoutFields = EditorLayoutSettings;
export interface EditorSectionProps { settings: AppSettings | undefined; update: (patch: Partial<AppSettings>) => void; }

type Override = Partial<AppSettings> & Partial<EditorLayoutSettings>;

const WEIGHT_TEXT: Record<number, string> = { 300: "细 300", 400: "常规 400", 500: "中等 500", 600: "半粗 600" };
const FACES = [{ value: "serif", label: "衬线（宋体）" }, { value: "sans", label: "黑体（界面字体）" }];

const PRESET_TABLE: { key: string; title: string; note: string; values: Override }[] = [
  {
    key: "default", title: "散文 / 默认", note: "接近纸书阅读感",
    values: { editorFontSize: 18, editorLineHeight: 1.95, editorLetterSpacing: 0.02, editorFontWeight: 400, paragraphSpacing: 12, pagePaddingX: 64, pagePaddingY: 48, maxContentWidth: 720, firstLineIndent: true },
  },
  {
    key: "compact", title: "紧凑", note: "信息密度更高，适合改稿",
    values: { editorFontSize: 16, editorLineHeight: 1.7, editorLetterSpacing: 0.01, editorFontWeight: 400, paragraphSpacing: 6, pagePaddingX: 40, pagePaddingY: 32, maxContentWidth: 860, firstLineIndent: true },
  },
  {
    key: "relaxed", title: "宽松", note: "大字号大留白，适合夜读",
    values: { editorFontSize: 20, editorLineHeight: 2.2, editorLetterSpacing: 0.04, editorFontWeight: 400, paragraphSpacing: 20, pagePaddingX: 96, pagePaddingY: 64, maxContentWidth: 680, firstLineIndent: true },
  },
];

function Frame({ children }: { children: ReactNode }) {
  return <Card className="p-4">{children}</Card>;
}

function ToggleRow({ title, note, on, onToggle }: { title: string; note: string; on: boolean; onToggle: (next: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0"><p className="text-sm text-ink">{title}</p><p className="mt-0.5 text-xs leading-relaxed text-ink-3">{note}</p></div>
      <Switch checked={on} onChange={onToggle} />
    </div>
  );
}

function DisplayCard({ layout, tr, patch }: { layout: EditorLayoutSettings; tr: Translate; patch: (next: Override) => void }) {
  return (
    <Frame>
      <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink"><Eye className="size-3.5 text-ink-3" aria-hidden />{tr("编辑显示")}</h3>
      <p className="mt-1 text-[11px] leading-5 text-ink-3">{tr("编辑器里显示哪些辅助信息，只影响写作界面。")}</p>
      <div className="mt-3 space-y-3">
        <ToggleRow title={tr("显示状态栏")} note={tr("底部字数、保存状态与章节进度")} on={layout.showStatusBar} onToggle={(showStatusBar) => patch({ showStatusBar })} />
        <ToggleRow title={tr("显示正文标注")} note={tr("AI 建议、选中块与批注提示")} on={layout.showInlineHints} onToggle={(showInlineHints) => patch({ showInlineHints })} />
        <ToggleRow title={tr("界面动效")} note={tr("面板滑入与按钮过渡动画")} on={layout.motionEnabled} onToggle={(motionEnabled) => patch({ motionEnabled })} />
      </div>
    </Frame>
  );
}

export function EditorSection({ settings, update }: EditorSectionProps) {
  const tr = useT();
  const notices = useToast();
  if (settings === undefined) return null;
  const layout = readEditorLayoutSettings(settings);
  const patch = (next: Override) => update(next);

  const resetLayout = () => {
    patch({
      editorFontSize: DEFAULT_APP_SETTINGS.editorFontSize, editorLineHeight: DEFAULT_APP_SETTINGS.editorLineHeight,
      proseFont: DEFAULT_APP_SETTINGS.proseFont, firstLineIndent: DEFAULT_APP_SETTINGS.firstLineIndent, ...DEFAULT_EDITOR_LAYOUT,
    });
    applySurfaceDataset("proseFont", DEFAULT_APP_SETTINGS.proseFont);
    notices.toast({ title: tr("已恢复默认排版"), description: tr("字号、行高、间距与边距均回到默认值"), tone: "success" });
  };

  const weightChoices = EDITOR_FONT_WEIGHTS.map((weight) => ({ value: String(weight), label: WEIGHT_TEXT[weight] ?? String(weight) }));
  const autoWidth = layout.maxContentWidth === 0;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-serif text-lg text-ink">{tr("编辑器")}</h2>
          <p className="mt-1 max-w-[62ch] text-[12px] leading-6 text-ink-3">{tr("调整写作页的字体、行距与页面留白。所有改动即时生效并自动保存。")}</p>
        </div>
        <Button variant="secondary" size="sm" className="shrink-0" icon={<RotateCcw className="size-3.5" aria-hidden />} onClick={resetLayout}>{tr("恢复默认")}</Button>
      </div>

      <div className="grid gap-4 @min-[900px]/settings:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
        <div className="space-y-4">
          <DisplayCard layout={layout} tr={tr} patch={patch} />

          <Frame>
            <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink"><Type className="size-3.5 text-ink-3" aria-hidden />{tr("字体")}</h3>
            <div className="mt-3 grid gap-x-6 gap-y-4 @min-[640px]/settings:grid-cols-2">
              <div className="min-w-0">
                <p className="mb-1.5 whitespace-nowrap text-[13px] font-medium text-ink-2">{tr("正文字体")}</p>
                <Select
                  aria-label={tr("正文字体")} value={settings.proseFont}
                  options={FACES.map((face) => ({ ...face, label: tr(face.label) }))}
                  onChange={(event) => {
                    const next = event.target.value === "sans" ? "sans" : "serif";
                    applySurfaceDataset("proseFont", next);
                    update({ proseFont: next });
                  }}
                />
              </div>
              <div className="min-w-0">
                <p className="mb-1.5 whitespace-nowrap text-[13px] font-medium text-ink-2">{tr("字重")}</p>
                <Select
                  aria-label={tr("字重")} value={String(layout.editorFontWeight)}
                  options={weightChoices.map((choice) => ({ ...choice, label: tr(choice.label) }))}
                  onChange={(event) => patch({ editorFontWeight: Number(event.target.value) })}
                />
              </div>
            </div>
            <p className="mt-2 text-[11px] leading-5 text-ink-3">{tr("衬线更接近纸书阅读感，黑体在暗色与高分屏下更清晰；正文常用常规 400。")}</p>
            <div className="mt-4 space-y-4">
              <Slider label={tr("字号")} min={14} max={32} step={1} value={settings.editorFontSize} hint={`${settings.editorFontSize}px`} onChange={(editorFontSize) => update({ editorFontSize })} />
              <Slider label={tr("行高")} min={1.2} max={3} step={0.05} value={settings.editorLineHeight} hint={settings.editorLineHeight.toFixed(2)} onChange={(editorLineHeight) => update({ editorLineHeight })} />
              <Slider label={tr("字间距")} min={0} max={0.1} step={0.005} value={layout.editorLetterSpacing} hint={`${Number(layout.editorLetterSpacing.toFixed(3))}em`} onChange={(editorLetterSpacing) => patch({ editorLetterSpacing })} />
            </div>
          </Frame>

          <Frame>
            <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink"><LayoutTemplate className="size-3.5 text-ink-3" aria-hidden />{tr("布局")}</h3>
            <div className="mt-3 space-y-4">
              <Switch checked={settings.firstLineIndent} onChange={(checked) => update({ firstLineIndent: checked })} label={tr("段首缩进两字")} hint={tr("中文小说习惯")} />
              <Slider label={tr("段落间距")} min={0} max={40} step={2} value={layout.paragraphSpacing} hint={`${layout.paragraphSpacing}px`} onChange={(paragraphSpacing) => patch({ paragraphSpacing })} />
              <Slider label={tr("左右页边距")} min={16} max={160} step={4} value={layout.pagePaddingX} hint={`${layout.pagePaddingX}px`} onChange={(pagePaddingX) => patch({ pagePaddingX })} />
              <Slider label={tr("上下页边距")} min={16} max={160} step={4} value={layout.pagePaddingY} hint={`${layout.pagePaddingY}px`} onChange={(pagePaddingY) => patch({ pagePaddingY })} />
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-[13px] font-medium text-ink-2">{tr("最大行宽")}</p>
                  <label className="flex items-center gap-1.5 text-[11.5px] text-ink-3">
                    <input type="checkbox" className="size-3.5 accent-[var(--accent)]" checked={autoWidth} onChange={(event) => patch({ maxContentWidth: event.target.checked ? 0 : 720 })} />
                    {tr("自适应（不限）")}
                  </label>
                </div>
                <Slider
                  min={620} max={1100} step={10} value={autoWidth ? 720 : layout.maxContentWidth} disabled={autoWidth}
                  hint={autoWidth ? tr("自适应") : `${layout.maxContentWidth}px`}
                  onChange={(maxContentWidth) => patch({ maxContentWidth })}
                />
              </div>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3.5">
              <span className="text-[11.5px] text-ink-3">{tr("快速预设")}</span>
              {PRESET_TABLE.map((preset) => (
                <Button
                  key={preset.key} variant="secondary" size="sm" icon={<Wand2 className="size-3.5" aria-hidden />}
                  onClick={() => { patch(preset.values); notices.toast({ title: tr("已套用「{name}」", { name: tr(preset.title) }), description: tr(preset.note), tone: "success" }); }}
                >
                  {tr(preset.title)}
                </Button>
              ))}
            </div>
          </Frame>
        </div>

        <EditorPreview fontSize={settings.editorFontSize} lineHeight={settings.editorLineHeight} proseFont={settings.proseFont} firstLineIndent={settings.firstLineIndent} layout={layout} />
      </div>
    </div>
  );
}
