import type { AppSettings } from "@/lib/types";

/** 编辑器正文排版参数（对应 AppSettings 中的写作台字段）。 */
export type EditorLayoutSettings = {
  editorFontWeight: number;
  editorLetterSpacing: number;
  paragraphSpacing: number;
  pagePaddingX: number;
  pagePaddingY: number;
  maxContentWidth: number;
  showStatusBar: boolean;
  showInlineHints: boolean;
  motionEnabled: boolean;
};

/** 缺省排版参数：设置未加载或旧数据缺字段时回落。 */
export const DEFAULT_EDITOR_LAYOUT: EditorLayoutSettings = {
  maxContentWidth: 720,
  pagePaddingY: 48,
  pagePaddingX: 64,
  paragraphSpacing: 12,
  editorLetterSpacing: 0.02,
  editorFontWeight: 400,
  motionEnabled: true,
  showInlineHints: true,
  showStatusBar: true,
};

/** 字重滑块允许的档位。 */
export const EDITOR_FONT_WEIGHTS = [300, 400, 500, 600] as const;

/** 类型尚未声明扩展字段时也能读取：把 AppSettings 与扩展字段都当作可选。 */
type LayoutSource =
  | (Partial<AppSettings> & Partial<EditorLayoutSettings>)
  | null
  | undefined;

function boundedNumber(raw: unknown, low: number, high: number, preset: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return preset;
  if (raw < low) return low;
  if (raw > high) return high;
  return raw;
}

function flagOr(raw: unknown, preset: boolean): boolean {
  return typeof raw === "boolean" ? raw : preset;
}

/** 把字重钳制到允许区间后，吸附到最近的允许档位（平局偏向较低档）。 */
function resolvedFontWeight(raw: unknown): number {
  const fallback = DEFAULT_EDITOR_LAYOUT.editorFontWeight;
  const lowest: number = EDITOR_FONT_WEIGHTS[0];
  const highest: number = EDITOR_FONT_WEIGHTS[EDITOR_FONT_WEIGHTS.length - 1];
  const target = boundedNumber(raw, lowest, highest, fallback);
  return EDITOR_FONT_WEIGHTS.reduce<number>(
    (best, candidate) =>
      Math.abs(candidate - target) < Math.abs(best - target) ? candidate : best,
    lowest,
  );
}

/** 解析编辑器排版设置；缺失或非法字段回落默认值并做范围钳制。 */
export function readEditorLayoutSettings(source: LayoutSource): EditorLayoutSettings {
  const raw: Partial<EditorLayoutSettings> = source ?? {};
  const preset = DEFAULT_EDITOR_LAYOUT;
  const width = boundedNumber(raw.maxContentWidth, 0, 1100, preset.maxContentWidth);
  const readableWidth = width === 0 ? 0 : Math.max(620, Math.min(1100, width));

  return {
    maxContentWidth: readableWidth,
    motionEnabled: flagOr(raw.motionEnabled, preset.motionEnabled),
    showInlineHints: flagOr(raw.showInlineHints, preset.showInlineHints),
    showStatusBar: flagOr(raw.showStatusBar, preset.showStatusBar),
    pagePaddingY: boundedNumber(raw.pagePaddingY, 16, 160, preset.pagePaddingY),
    pagePaddingX: boundedNumber(raw.pagePaddingX, 16, 160, preset.pagePaddingX),
    paragraphSpacing: boundedNumber(raw.paragraphSpacing, 0, 40, preset.paragraphSpacing),
    editorLetterSpacing: boundedNumber(raw.editorLetterSpacing, 0, 0.1, preset.editorLetterSpacing),
    editorFontWeight: resolvedFontWeight(raw.editorFontWeight),
  };
}
