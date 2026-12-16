"use client";

import { Fragment } from "react";
import { Focus, Type } from "lucide-react";
import { IconButton, Kbd, Tooltip } from "@/components/ui/kit";
import { cn, formatWords } from "@/lib/ui/cn";
import type { SaveState, SelectionInfo } from "@/lib/editor/types";
import styles from "./EditorStatusBar.module.css";
import { SaveIndicator } from "./SaveIndicator";
import { useT } from "@/lib/i18n";

type Translate = ReturnType<typeof useT>;

/** 阅读时长：按 400 字/分钟向上取整 */
export function estimateReadingMinutes(totalWords: number): number {
  const usable = Number.isFinite(totalWords) && totalWords > 0 ? totalWords : 0;
  if (usable === 0) return 0;
  return Math.ceil(usable / 400);
}

interface StatusStripProps {
  readonly wordCount: number;
  readonly paragraphCount: number;
  readonly selection: SelectionInfo;
  readonly saveState: SaveState;
  readonly lastSavedAt: string | null;
  readonly typewriter: boolean;
  readonly focusParagraph: boolean;
  readonly onToggleTypewriter: () => void;
  readonly onToggleFocusParagraph: () => void;
  readonly className?: string;
}

type MetricSegment = {
  id: "words" | "paragraphs" | "reading";
  label: string;
  hint?: string;
  visibilityClass?: string;
  dividerClass?: string;
};

function buildMetricSegments(tr: Translate, wordCount: number, paragraphCount: number, minutes: number): MetricSegment[] {
  return [
    {
      id: "words",
      label: tr("{words} 字", { words: formatWords(wordCount) }),
      dividerClass: "",
    },
    {
      id: "paragraphs",
      label: tr("段落 {n}", { n: paragraphCount, count: paragraphCount }),
      hint: tr("按非空段落统计"),
      visibilityClass: styles.paragraphs,
      dividerClass: styles.paragraphs,
    },
    {
      id: "reading",
      label: tr("阅读 {n} 分钟", { n: minutes }),
      hint: tr("按 400 字/分钟估算"),
      visibilityClass: styles.reading,
      dividerClass: styles.reading,
    },
  ];
}

type AuxiliaryToggle = {
  id: "typewriter" | "focus";
  caption: string;
  hint: string;
  active: boolean;
  onClick: () => void;
  glyph: typeof Type;
};

function AuxiliaryToggleButton({ caption, hint, active, onClick, glyph: Glyph }: AuxiliaryToggle) {
  return (
    <Tooltip label={hint}>
      <IconButton label={caption} size="sm" active={active} onClick={onClick}>
        <Glyph className="size-3.5" />
      </IconButton>
    </Tooltip>
  );
}

function SaveShortcutHint({ caption }: { caption: string }) {
  const keycaps = ["Ctrl", "S"];
  return (
    <span title={caption} className={cn(styles.shortcut, "mr-1 items-center gap-1 text-ink-4")}>
      {keycaps.map((key, index) => (
        <Fragment key={key}>
          {index > 0 ? <span>+</span> : null}
          <Kbd>{key}</Kbd>
        </Fragment>
      ))}
    </span>
  );
}

/** 正文底部状态条（非沉浸模式）：指标分段由配置数组驱动，写作辅助开关独立渲染。 */
export function EditorStatusBar(props: StatusStripProps) {
  const translate = useT();
  const minutes = estimateReadingMinutes(props.wordCount);
  const segments = buildMetricSegments(translate, props.wordCount, props.paragraphCount, minutes);
  const selectionLabel = props.selection.empty
    ? null
    : translate("已选中 {n} 字", { n: props.selection.text.length });
  const toggles: AuxiliaryToggle[] = [
    {
      id: "typewriter",
      caption: translate("打字机滚动"),
      hint: translate("打字机滚动（光标保持在屏幕约 38% 高度）"),
      active: props.typewriter,
      onClick: props.onToggleTypewriter,
      glyph: Type,
    },
    {
      id: "focus",
      caption: translate("专注段落"),
      hint: translate("专注段落（淡化其他段落）"),
      active: props.focusParagraph,
      onClick: props.onToggleFocusParagraph,
      glyph: Focus,
    },
  ];
  const footerClass = cn(
    styles.bar,
    "border-t border-line bg-surface/80 text-[11.5px] text-ink-3",
    props.className,
  );
  const contentClass = styles.content;
  const controlsClass = styles.controls;

  return (
    <footer aria-label={translate("写作状态栏")} className={footerClass}>
      <div className={contentClass}>
        {segments.map((segment) => (
          <Fragment key={segment.id}>
            <span title={segment.hint} className={cn("tabular-nums", segment.visibilityClass)}>
              {segment.label}
            </span>
            <span
              aria-hidden
              className={segment.id === "words" ? "h-3 w-px bg-line" : cn("h-3 w-px bg-line", segment.dividerClass)}
            />
          </Fragment>
        ))}
        <SaveIndicator state={props.saveState} lastSavedAt={props.lastSavedAt} />
        {selectionLabel ? (
          <span className={cn(styles.selection, "tabular-nums text-accent")}>
            {selectionLabel}
          </span>
        ) : null}
        <div className={controlsClass}>
          <SaveShortcutHint caption={translate("保存快捷键")} />
          {toggles.map((toggle) => (
            <AuxiliaryToggleButton key={toggle.id} {...toggle} />
          ))}
        </div>
      </div>
    </footer>
  );
}
