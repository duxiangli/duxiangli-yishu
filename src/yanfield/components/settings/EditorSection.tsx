"use client";

import type { ReactNode } from "react";
import { Eye, LayoutTemplate, RotateCcw, Type, Wand2 } from "lucide-react";
import { DEFAULT_EDITOR_LAYOUT, EDITOR_FONT_WEIGHTS, readEditorLayoutSettings, type EditorLayoutSettings } from "@/lib/editor/settings";
import { applySurfaceDataset } from "@/lib/ui/theme";
import { useT, type Translate } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";
import { Button, Card, Select, Slider, Switch, useToast } from "@/components/ui/kit";
import { DEFAULT_APP_SETTINGS } from "@/lib/types";
import { EditorPreview } from "./EditorPreview";

export interface EditorSectionProps {
  update: (patch: Partial<AppSettings>) => void;
  settings: AppSettings | undefined;
}
export type EditorLayoutFields = EditorLayoutSettings;

type Override = Partial<AppSettings> & Partial<EditorLayoutSettings>;
type NumberSlider = {
  id: string;
  caption: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
  onSlide: (next: number) => void;
};

/** 字重 → 中文档位（键即 i18n 文案）。 */
function weightLabel(weight: number, tr: Translate): string {
  switch (weight) {
    case 300: return tr("细 300");
    case 400: return tr("常规 400");
    case 500: return tr("中等 500");
    case 600: return tr("半粗 600");
    default: return String(weight);
  }
}

/** 显示开关的标题与说明。 */
function displayCopy(field: "showStatusBar" | "showInlineHints" | "motionEnabled", tr: Translate) {
  switch (field) {
    case "showStatusBar": return { title: tr("显示状态栏"), note: tr("底部字数、保存状态与章节进度") };
    case "showInlineHints": return { title: tr("显示正文标注"), note: tr("AI 建议、选中块与批注提示") };
    default: return { title: tr("界面动效"), note: tr("面板滑入与按钮过渡动画") };
  }
}

/** 排版预设的名称与说明。 */
function presetCopy(key: string, tr: Translate) {
  if (key === "relaxed") return { title: tr("宽松"), note: tr("大字号大留白，适合夜读") };
  if (key === "compact") return { title: tr("紧凑"), note: tr("信息密度更高，适合改稿") };
  return { title: tr("散文 / 默认"), note: tr("接近纸书阅读感") };
}

/** 三套排版预设：覆盖字号、行高、字距、字重、段距与页边距。 */
const LAYOUT_PRESETS: ReadonlyArray<{ key: string; values: Override }> = [
  {
    key: "relaxed",
    values: { maxContentWidth: 680, pagePaddingY: 64, pagePaddingX: 96, paragraphSpacing: 20, editorFontWeight: 400, editorLetterSpacing: 0.04, editorLineHeight: 2.2, editorFontSize: 20, firstLineIndent: true },
  },
  {
    key: "default",
    values: { maxContentWidth: 720, pagePaddingY: 48, pagePaddingX: 64, paragraphSpacing: 12, editorFontWeight: 400, editorLetterSpacing: 0.02, editorLineHeight: 1.95, editorFontSize: 18, firstLineIndent: true },
  },
  {
    key: "compact",
    values: { maxContentWidth: 860, pagePaddingY: 32, pagePaddingX: 40, paragraphSpacing: 6, editorFontWeight: 400, editorLetterSpacing: 0.01, editorLineHeight: 1.7, editorFontSize: 16, firstLineIndent: true },
  },
];

type DisplayField = "showStatusBar" | "showInlineHints" | "motionEnabled";
const DISPLAY_SWITCHES: ReadonlyArray<DisplayField> = ["showStatusBar", "showInlineHints", "motionEnabled"];

function GroupCard({ caption, glyph, children }: {
  caption: string;
  glyph?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="p-4">
      <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
        {glyph}
        {caption}
      </h3>
      {children}
    </Card>
  );
}

function SwitchLine({ title, note, checked, onToggle }: {
  title: string;
  note: string;
  checked: boolean;
  onToggle: (next: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm text-ink">{title}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-ink-3">{note}</p>
      </div>
      <Switch checked={checked} onChange={onToggle} />
    </div>
  );
}

function FontSelect({ caption, value, options, onPick }: {
  caption: string;
  value: string;
  options: { value: string; label: string }[];
  onPick: (raw: string) => void;
}) {
  return (
    <div className="min-w-0">
      <p className="mb-1.5 whitespace-nowrap text-[13px] font-medium text-ink-2">{caption}</p>
      <Select
        aria-label={caption}
        options={options}
        value={value}
        onChange={(event) => onPick(event.target.value)}
      />
    </div>
  );
}

export function EditorSection(props: EditorSectionProps) {
  const { settings, update } = props;
  const tr = useT();
  const { toast } = useToast();
  if (settings === undefined) return null;

  const viewLayout = readEditorLayoutSettings(settings);
  const applyPatch = (next: Override) => update(next);
  const autoWidth = viewLayout.maxContentWidth === 0;
  const toggleAutoWidth = (checked: boolean) => applyPatch({ maxContentWidth: checked ? 0 : 720 });

  const restoreDefaults = () => {
    const defaults = DEFAULT_APP_SETTINGS;
    applySurfaceDataset("proseFont", defaults.proseFont);
    applyPatch({
      ...DEFAULT_EDITOR_LAYOUT,
      firstLineIndent: defaults.firstLineIndent,
      editorLineHeight: defaults.editorLineHeight,
      editorFontSize: defaults.editorFontSize,
      proseFont: defaults.proseFont,
    });
    const noticeTitle = tr("已恢复默认排版");
    toast({ tone: "success", description: tr("字号、行高与间距都回到默认值"), title: noticeTitle });
  };

  const weightOptions = EDITOR_FONT_WEIGHTS.map((weight) => ({
    value: String(weight),
    label: weightLabel(weight, tr),
  }));
  const faceOptions = [
    { value: "serif", label: tr("衬线（宋体）") },
    { value: "sans", label: tr("黑体（界面字体）") },
  ];

  const fontSelects = [
    {
      id: "face",
      caption: tr("正文字体"),
      value: settings.proseFont,
      options: faceOptions,
      onPick: (raw: string) => {
        const picked = raw === "sans" ? "sans" : "serif";
        applySurfaceDataset("proseFont", picked);
        update({ proseFont: picked });
      },
    },
    {
      id: "weight",
      caption: tr("字重"),
      value: String(viewLayout.editorFontWeight),
      options: weightOptions,
      onPick: (raw: string) => applyPatch({ editorFontWeight: Number(raw) }),
    },
  ];

  const typeSliders: NumberSlider[] = [
    { id: "size", caption: "字号", value: settings.editorFontSize, min: 14, max: 32, step: 1, hint: `${settings.editorFontSize}px`, onSlide: (editorFontSize) => update({ editorFontSize }) },
    { id: "leading", caption: "行高", value: settings.editorLineHeight, min: 1.2, max: 3, step: 0.05, hint: settings.editorLineHeight.toFixed(2), onSlide: (editorLineHeight) => update({ editorLineHeight }) },
    { id: "tracking", caption: "字间距", value: viewLayout.editorLetterSpacing, min: 0, max: 0.1, step: 0.005, hint: `${Number(viewLayout.editorLetterSpacing.toFixed(3))}em`, onSlide: (editorLetterSpacing) => applyPatch({ editorLetterSpacing }) },
  ];

  const layoutSliders: NumberSlider[] = [
    { id: "gap", caption: "段落间距", value: viewLayout.paragraphSpacing, min: 0, max: 40, step: 2, hint: `${viewLayout.paragraphSpacing}px`, onSlide: (paragraphSpacing) => applyPatch({ paragraphSpacing }) },
    { id: "padX", caption: tr("左右页边距"), value: viewLayout.pagePaddingX, min: 16, max: 160, step: 4, hint: `${viewLayout.pagePaddingX}px`, onSlide: (pagePaddingX) => applyPatch({ pagePaddingX }) },
    { id: "padY", caption: tr("上下页边距"), value: viewLayout.pagePaddingY, min: 16, max: 160, step: 4, hint: `${viewLayout.pagePaddingY}px`, onSlide: (pagePaddingY) => applyPatch({ pagePaddingY }) },
    { id: "measure", caption: "最大行宽", value: autoWidth ? 720 : viewLayout.maxContentWidth, min: 620, max: 1100, step: 10, disabled: autoWidth, hint: autoWidth ? tr("自适应") : `${viewLayout.maxContentWidth}px`, onSlide: (maxContentWidth) => applyPatch({ maxContentWidth }) },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-serif text-ink text-[19px]">{tr("编辑器")}</h2>
          <p className="mt-1.5 max-w-[60ch] text-[12px] leading-6 text-ink-3">
            {tr("调写作页的字体、行距与留白；改动即时生效、自动保存。")}
          </p>
        </div>
        <Button
          size="sm"
          variant="secondary"
          className="shrink-0"
          icon={<RotateCcw className="size-3.5" aria-hidden />}
          onClick={restoreDefaults}
        >
          {tr("恢复默认")}
        </Button>
      </div>

      <div className="grid gap-5 @min-[900px]/settings:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
        <div className="space-y-3.5">
          <GroupCard caption={tr("编辑显示")} glyph={<Eye className="size-3.5 text-ink-3" aria-hidden />}>
            <p className="mt-1.5 text-[11px] leading-5 text-ink-4">
              {tr("这些辅助信息只在写作界面显示。")}
            </p>
            <div className="mt-3 space-y-3">
              {DISPLAY_SWITCHES.map((field) => {
                const copy = displayCopy(field, tr);
                return (
                  <SwitchLine
                    key={field}
                    title={copy.title}
                    note={copy.note}
                    checked={Boolean(viewLayout[field])}
                    onToggle={(next) => applyPatch({ [field]: next })}
                  />
                );
              })}
            </div>
          </GroupCard>

          <GroupCard caption={tr("字体")} glyph={<Type className="size-3.5 text-ink-3" aria-hidden />}>
            <div className="mt-3 grid gap-x-6 gap-y-4 @min-[640px]/settings:grid-cols-2">
              {fontSelects.map((item) => (
                <FontSelect
                  key={item.id}
                  caption={item.caption}
                  value={item.value}
                  options={item.options}
                  onPick={item.onPick}
                />
              ))}
            </div>
            <p className="mt-2 text-[11px] leading-5 text-ink-4">
              {tr("衬线更接近纸书，黑体在暗色与高分屏更清晰；正文常用 400。")}
            </p>
            <div className="mt-4 space-y-4">
              {typeSliders.map((slider) => (
                <Slider
                  key={slider.id}
                  label={tr(slider.caption)}
                  hint={slider.hint}
                  min={slider.min}
                  max={slider.max}
                  step={slider.step}
                  value={slider.value}
                  onChange={slider.onSlide}
                />
              ))}
            </div>
          </GroupCard>

          <GroupCard caption={tr("布局")} glyph={<LayoutTemplate className="size-3.5 text-ink-3" aria-hidden />}>
            <div className="mt-3 space-y-4">
              <Switch
                label={tr("段首缩进两字")}
                hint={tr("中文小说习惯")}
                checked={settings.firstLineIndent}
                onChange={(next) => update({ firstLineIndent: next })}
              />

              {layoutSliders.slice(0, 3).map((slider) => (
                <Slider
                  key={slider.id}
                  label={tr(slider.caption)}
                  hint={slider.hint}
                  min={slider.min}
                  max={slider.max}
                  step={slider.step}
                  value={slider.value}
                  onChange={slider.onSlide}
                />
              ))}

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <p className="text-ink-2 font-medium text-[12.5px]">{tr("最大行宽")}</p>
                  <label className="flex items-center gap-2 text-[11.5px] text-ink-3">
                    <input
                      type="checkbox"
                      checked={autoWidth}
                      onChange={(event) => toggleAutoWidth(event.target.checked)}
                      className="accent-[var(--accent)] size-3.5"
                    />
                    {tr("自适应（不限）")}
                  </label>
                </div>
                {layoutSliders.slice(3).map((slider) => (
                  <Slider
                    key={slider.id}
                    hint={slider.hint}
                    min={slider.min}
                    max={slider.max}
                    step={slider.step}
                    value={slider.value}
                    disabled={slider.disabled}
                    onChange={slider.onSlide}
                  />
                ))}
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2.5 border-t border-line pt-4">
              <span className="text-[12px] text-ink-3">{tr("快速预设")}</span>
              {LAYOUT_PRESETS.map((preset) => {
                const copy = presetCopy(preset.key, tr);
                return (
                  <Button
                    key={preset.key}
                    icon={<Wand2 className="size-3.5" aria-hidden />}
                    onClick={() => {
                      applyPatch(preset.values);
                      toast({
                        tone: "success",
                        description: copy.note,
                        title: tr("已套用「{name}」", { name: copy.title }),
                      });
                    }}
                    size="sm"
                    variant="secondary"
                  >
                    {copy.title}
                  </Button>
                );
              })}
            </div>
          </GroupCard>
        </div>

        <EditorPreview
          layout={viewLayout}
          firstLineIndent={settings.firstLineIndent}
          proseFont={settings.proseFont}
          lineHeight={settings.editorLineHeight}
          fontSize={settings.editorFontSize}
        />
      </div>
    </div>
  );
}
