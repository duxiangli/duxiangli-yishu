"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import type { Editor } from "@tiptap/react";
import { closeHistory } from "@tiptap/pm/history";
import { ChevronDown, ChevronUp, Replace, Search, X } from "lucide-react";

import { Button, IconButton, Tooltip } from "@/components/ui/kit";
import { cn } from "@/lib/ui/cn";
import {
  clampMatchIndex,
  collectTextSegments,
  findMatches,
  sortMatchesForReplacement,
  stepMatchIndex,
  type FindMatch,
} from "@/lib/editor/find";
import { findHighlightKey, revealProsePosition } from "@/lib/editor/find-highlight";
import { useT } from "@/lib/i18n";

interface FindReplaceBarProps {
  readonly editor: Editor | null;
  readonly open: boolean;
  /** 每次递增表示请求重新聚焦查找输入框（Ctrl/⌘+F 反复按下时） */
  readonly focusRequest?: number;
  readonly onClose: () => void;
  readonly className?: string;
}

const FIELD_SKIN = "h-7 min-w-0 flex-1 rounded-sm border border-line bg-paper px-2 text-[12.5px] text-ink outline-none placeholder:text-ink-4 focus:border-accent/60 focus:ring-2 focus:ring-accent/10";
const GHOST_BUTTON = "h-7 shrink-0 px-2 text-[12px]";
const DISABLED_SKIN = "disabled:pointer-events-none disabled:opacity-35";
const ROW_SKIN = "flex items-center gap-1.5";

function collectMatches(editor: Editor | null, needle: string): FindMatch[] {
  if (!editor) return [];
  return findMatches(collectTextSegments(editor.state.doc), needle);
}

function dispatchHighlight(editor: Editor, hits: FindMatch[], position: number): void {
  const index = clampMatchIndex(position, hits.length);
  editor.view.dispatch(editor.state.tr.setMeta(findHighlightKey, { matches: hits, activeIndex: index }));
}

function isUndoShortcut(event: KeyboardEvent<HTMLInputElement>): boolean {
  const modifier = event.ctrlKey || event.metaKey;
  return modifier && !event.altKey && event.key.toLowerCase() === "z";
}

function haltEvent(event: KeyboardEvent<HTMLInputElement>, alsoStopBubble = false): void {
  event.preventDefault();
  if (alsoStopBubble) event.stopPropagation();
}

function ReplaceActionButton({
  label,
  tip,
  disabled,
  onPress,
}: {
  label: string;
  tip: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const buttonProps = {
    variant: "ghost" as const,
    size: "sm" as const,
    disabled,
    onClick: onPress,
    title: tip,
    className: GHOST_BUTTON,
  };
  return <Button {...buttonProps}>{label}</Button>;
}

/**
 * 查找 / 替换浮条（Ctrl/⌘+F 打开，Esc 关闭）。
 * 只做单段内纯文本匹配；命中由编辑器装饰高亮，不改变光标或正文选区。
 */
export function FindReplaceBar({ editor, open, focusRequest = 0, onClose, className }: FindReplaceBarProps) {
  const tr = useT();
  const [needle, setNeedle] = useState("");
  const [replacementText, setReplacementText] = useState("");
  const [hits, setHits] = useState<FindMatch[]>([]);
  const [position, setPosition] = useState(0);
  const [scrollSignal, setScrollSignal] = useState(0);
  const appliedSignal = useRef(0);
  const needleRef = useRef<HTMLInputElement | null>(null);
  const replacementRef = useRef<HTMLInputElement | null>(null);
  const focusedField = useRef<"needle" | "replacement">("needle");
  const hasReplaced = useRef(false);

  const refreshMatches = useCallback(() => {
    setHits(collectMatches(editor, needle));
  }, [editor, needle]);

  // 打开（或反复按 Ctrl/⌘+F）时聚焦查找框并全选，直接输入即可换关键词
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      const input = needleRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      input.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, focusRequest]);

  // 查询词变化后重新计算命中，并回到第一处
  useEffect(() => {
    if (!open) {
      setHits([]);
      setPosition(0);
      return;
    }
    refreshMatches();
    setPosition(0);
  }, [open, refreshMatches]);

  // 正文被外部修改（自动保存、AI 应用、撤销…）时刷新命中数，保持序号合法
  useEffect(() => {
    if (!open || !editor) return;
    const handleTransaction = (payload: { transaction: { docChanged: boolean } }) => {
      if (!payload.transaction.docChanged) return;
      const latest = collectMatches(editor, needle);
      setHits(latest);
      setPosition((index) => clampMatchIndex(index, latest.length));
    };
    editor.on("transaction", handleTransaction);
    return () => {
      editor.off("transaction", handleTransaction);
    };
  }, [open, editor, needle]);

  useEffect(() => {
    if (!open || !editor || editor.isDestroyed) return;
    dispatchHighlight(editor, hits, position);
  }, [open, editor, hits, position]);

  useEffect(() => {
    if (!open || !editor || scrollSignal === appliedSignal.current) return;
    const frame = window.requestAnimationFrame(() => {
      appliedSignal.current = scrollSignal;
      if (editor.isDestroyed) return;
      editor.view.dom.querySelector(".yf-find-active")?.scrollIntoView({ block: "center" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, editor, scrollSignal]);

  useEffect(() => {
    if (!open || !editor) return;
    return () => {
      if (!editor.isDestroyed) dispatchHighlight(editor, [], 0);
    };
  }, [open, editor]);

  const dismiss = () => {
    onClose();
    editor?.commands.focus();
  };

  const step = (direction: 1 | -1) => {
    if (hits.length === 0) return;
    setPosition((index) => stepMatchIndex(index, hits.length, direction));
    setScrollSignal((value) => value + 1);
  };

  const refocusField = () => {
    const target = focusedField.current === "replacement" ? replacementRef : needleRef;
    target.current?.focus();
  };

  const replaceCurrentMatch = () => {
    if (!editor?.isEditable || hits.length === 0) return;
    const match = hits[clampMatchIndex(position, hits.length)];
    const change = closeHistory(editor.state.tr.insertText(replacementText, match.from, match.to));
    editor.view.dispatch(change);
    revealProsePosition(editor.view, match.from);
    hasReplaced.current = true;
    refocusField();
  };

  const replaceAllMatches = () => {
    if (!editor?.isEditable || hits.length === 0) return;
    const transaction = editor.state.tr;
    for (const match of sortMatchesForReplacement(hits)) {
      transaction.insertText(replacementText, match.from, match.to);
    }
    editor.view.dispatch(closeHistory(transaction));
    setPosition(0);
    hasReplaced.current = true;
    refocusField();
  };

  const handleHistoryKey = (event: KeyboardEvent<HTMLInputElement>): boolean => {
    if (!editor?.isEditable || !hasReplaced.current || !isUndoShortcut(event)) return false;
    haltEvent(event, true);
    if (event.shiftKey) {
      editor.commands.redo();
    } else {
      editor.commands.undo();
    }
    return true;
  };

  const handleNeedleKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (handleHistoryKey(event)) return;
    switch (event.key) {
      case "Enter":
        haltEvent(event);
        step(event.shiftKey ? -1 : 1);
        break;
      case "Escape":
        haltEvent(event, true);
        dismiss();
        break;
      default:
        break;
    }
  };

  const handleReplacementKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (handleHistoryKey(event)) return;
    switch (event.key) {
      case "Enter":
        haltEvent(event);
        replaceCurrentMatch();
        break;
      case "Escape":
        haltEvent(event, true);
        dismiss();
        break;
      default:
        break;
    }
  };

  const changeNeedle = (event: ChangeEvent<HTMLInputElement>) => {
    hasReplaced.current = false;
    setNeedle(event.target.value);
  };

  const changeReplacement = (event: ChangeEvent<HTMLInputElement>) => {
    hasReplaced.current = false;
    setReplacementText(event.target.value);
  };

  if (!open || !editor) return null;
  const resolvedIndex = clampMatchIndex(position, hits.length);
  const positionLabel = hits.length === 0 ? "0 / 0" : `${resolvedIndex + 1} / ${hits.length}`;
  const noMatches = hits.length === 0;
  const replaceDisabled = !editor.isEditable || noMatches;
  const inputAttrs = {
    autoComplete: "off",
    spellCheck: false,
    className: FIELD_SKIN,
  };
  const needleAttrs = {
    ...inputAttrs,
    ref: needleRef,
    value: needle,
    placeholder: tr("查找"),
    "aria-label": tr("查找内容"),
  };
  const replacementAttrs = {
    ...inputAttrs,
    ref: replacementRef,
    value: replacementText,
    placeholder: tr("替换为"),
    "aria-label": tr("替换内容"),
  };
  const navigationButtons = [
    {
      key: "previous",
      tip: tr("上一个 (Shift+Enter)"),
      label: tr("上一个"),
      glyph: <ChevronUp className="size-3.5" />,
      run: () => step(-1),
    },
    {
      key: "next",
      tip: tr("下一个 (Enter)"),
      label: tr("下一个"),
      glyph: <ChevronDown className="size-3.5" />,
      run: () => step(1),
    },
    {
      key: "close",
      tip: tr("关闭查找替换 (Esc)"),
      label: tr("关闭查找替换"),
      glyph: <X className="size-3.5" />,
      run: dismiss,
    },
  ];

  return (
    <div
      role="dialog"
      aria-label={tr("查找与替换")}
      className={cn(
        "absolute right-3 z-30 flex w-[360px] max-w-[calc(100%_-_1.5rem)] flex-col gap-1.5 rounded-lg border border-line bg-surface p-2 shadow-float",
        className,
      )}
    >
      <div className={ROW_SKIN}>
        <Search aria-hidden className="size-3.5 shrink-0 text-ink-4" />
        <input
          {...needleAttrs}
          onChange={changeNeedle}
          onKeyDown={handleNeedleKey}
          onFocus={() => {
            focusedField.current = "needle";
          }}
        />
        <span aria-live="polite" className="shrink-0 tabular-nums text-[11px] text-ink-4">
          {positionLabel}
        </span>
        {navigationButtons.map((button) => {
          const iconProps = {
            size: "sm" as const,
            disabled: button.key !== "close" && noMatches,
            onClick: button.run,
            className: DISABLED_SKIN,
          };
          return (
            <Tooltip key={button.key} label={button.tip}>
              <IconButton {...iconProps} label={button.label}>
                {button.glyph}
              </IconButton>
            </Tooltip>
          );
        })}
      </div>
      <div className={ROW_SKIN}>
        <Replace aria-hidden className="size-3.5 shrink-0 text-ink-4" />
        <input
          {...replacementAttrs}
          onChange={changeReplacement}
          onKeyDown={handleReplacementKey}
          onFocus={() => {
            focusedField.current = "replacement";
          }}
        />
        <ReplaceActionButton
          label={tr("替换")}
          tip={tr("替换当前命中 (Enter)")}
          disabled={replaceDisabled}
          onPress={replaceCurrentMatch}
        />
        <ReplaceActionButton
          label={tr("全部替换")}
          tip={tr("替换全部命中")}
          disabled={replaceDisabled}
          onPress={replaceAllMatches}
        />
      </div>
    </div>
  );
}
