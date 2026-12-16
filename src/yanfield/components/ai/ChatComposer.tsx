"use client";

/**
 * 会话输入区（面板底部）：
 * - 文本域随内容自适应，最高 180px；Enter 发送，Shift+Enter 换行，输入法合成期间不误发；
 * - `@` 唤起资料引用选择，选中后生成可移除的引用胶囊；
 * - 行首 `/` 或「技能」模式展开技能清单，选中后把示例指令写入输入区；
 * - 左侧挂载模型选择器、编审选项浮层与文风下拉；生成中展示停止按钮；
 * - 订阅编辑器选区事件，提示「将引用选中正文 N 字」。
 */
import * as React from "react";
import { AtSign, BookMarked, Check, ChevronDown, Palette, Send, Sparkles, Square, X } from "lucide-react";
import { Button, Dropdown, IconButton, type DropdownItem } from "@/components/ui/kit";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import { requestedChapterTool } from "@/lib/ai/agent/chapter-tool";
import type { MentionOption, MentionRef, PanelMode } from "./types";
import { MENTION_TYPE_LABEL } from "./utils";
import { STYLE_OPTIONS } from "./styles";
import type { SkillOption } from "./skills";
import { MentionPicker } from "./MentionPicker";

export interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  mode: PanelMode;
  onModeChange: (mode: PanelMode) => void;
  mentions: MentionRef[];
  onMentionsChange: (mentions: MentionRef[]) => void;
  onSend: () => void;
  onStop: () => void;
  streaming: boolean;
  sending?: boolean;
  disabled?: boolean;
  novelId: string;
  chapterId?: string | null;
  placeholder?: string;
  onOpenContext?: () => void;
  includeSelection?: boolean;
  agentName?: string;
  onOpenAgent?: () => void;
  style?: string | null;
  onStyleChange?: (style: string | null) => void;
  modelSlot?: React.ReactNode;
  editorialSlot?: React.ReactNode;
  skillOptions?: SkillOption[];
  task?: { label: string; hint?: string } | null;
  onClearTask?: () => void;
  focusSignal?: number;
  className?: string;
}

type TriggerToken = { open: boolean; query: string; start: number };

const SHUT: TriggerToken = { open: false, query: "", start: 0 };
const MENTION_RUN = /(^|\s)@([^\s@]*)$/;
const SLASH_RUN = /(^|\s)\/([^\s/]*)$/;
const COMPOSING_ENTER = 229;
const TEXTAREA_MAX = 180;

function scanTrigger(text: string, caret: number, shape: RegExp): TriggerToken | null {
  const hit = shape.exec(text.slice(0, caret));
  if (!hit) return null;
  const query = hit[2];
  return { open: true, query, start: caret - query.length - 1 };
}

function foldTrigger(prev: TriggerToken, next: TriggerToken | null): TriggerToken {
  if (next) return next;
  return prev.open ? SHUT : prev;
}

function mentionKey(ref: MentionRef): string {
  return `${ref.type}:${ref.id}`;
}

interface SkillListProps {
  options: SkillOption[];
  onChoose: (option: SkillOption) => void;
  variant: "popup" | "inline";
}

function SkillPickerList({ options, onChoose, variant }: SkillListProps) {
  const tr = useT();
  const inline = variant === "inline";
  return (
    <div className={inline ? 'overflow-y-auto max-h-52 scroll-thin' : 'overflow-y-auto max-h-56 scroll-thin'}>
      {options.map((option) => (
        <button
          key={option.label}
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onChoose(option)}
          className={
            inline
              ? 'hover:bg-surface-2 duration-150 transition-colors text-left py-1.5 px-1.5 rounded-sm gap-1.5 items-start w-full flex'
              : 'hover:bg-surface-2 duration-150 transition-colors text-left py-1.5 px-2 rounded-sm w-full block'
          }
        >
          {inline ? <Sparkles className='text-ink-4 shrink-0 size-3 mt-0.5' /> : null}
          <span className={inline ? 'flex-1 min-w-0' : undefined}>
            <span className={inline ? 'text-ink-2 text-[12px] block' : 'text-ink-2 text-[12px] block'}>
              {tr(option.label)}
            </span>
            {option.hint ? (
              <span
                className={
                  inline
                    ? 'text-ink-4 leading-snug text-[10.5px] block mt-0.5'
                    : 'text-ink-4 text-[10.5px] truncate block mt-0.5'
                }
              >
                {tr(option.hint)}
              </span>
            ) : null}
          </span>
        </button>
      ))}
    </div>
  );
}

export function ChatComposer(props: ChatComposerProps) {
  const {
    value,
    onChange,
    mode,
    onModeChange,
    mentions,
    onMentionsChange,
    onSend,
    onStop,
    streaming,
    sending = false,
    disabled = false,
    novelId,
    chapterId,
    placeholder,
    onOpenContext,
    includeSelection = true,
    style = null,
    onStyleChange,
    modelSlot,
    editorialSlot,
    skillOptions,
    task = null,
    onClearTask,
    focusSignal,
    className,
  } = props;

  const tr = useT();
  const fieldRef = React.useRef<HTMLTextAreaElement | null>(null);
  const pickFirstRef = React.useRef<(() => boolean) | null>(null);
  const composingRef = React.useRef(false);
  const [mention, setMention] = React.useState<TriggerToken>(SHUT);
  const [slash, setSlash] = React.useState<TriggerToken>(SHUT);
  const [selectedText, setSelectedText] = React.useState("");
  const caretRef = React.useRef(0);

  const syncHeight = React.useCallback(() => {
    const node = fieldRef.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, TEXTAREA_MAX)}px`;
  }, []);

  React.useEffect(syncHeight, [value, syncHeight]);

  React.useEffect(() => {
    if (!focusSignal) return;
    const node = fieldRef.current;
    if (!node) return;
    node.focus();
    const tail = node.value.length;
    node.setSelectionRange(tail, tail);
  }, [focusSignal]);

  React.useEffect(() => {
    const onEditorSelection = (raw: Event) => {
      const detail = (raw as CustomEvent<{ text?: string; empty?: boolean }>).detail;
      const usable = !detail?.empty && typeof detail?.text === "string";
      setSelectedText(usable ? detail!.text! : "");
    };
    window.addEventListener("yanfield:editor-selection", onEditorSelection as EventListener);
    return () => {
      window.removeEventListener("yanfield:editor-selection", onEditorSelection as EventListener);
    };
  }, []);

  const refreshTriggers = React.useCallback(
    (node: HTMLTextAreaElement) => {
      const caret = node.selectionStart ?? 0;
      const nextMention = scanTrigger(node.value, caret, MENTION_RUN);
      const nextSlash = (skillOptions?.length ?? 0) > 0 ? scanTrigger(node.value, caret, SLASH_RUN) : null;
      caretRef.current = caret;
      setMention((prev) => (nextSlash ? (prev.open ? SHUT : prev) : foldTrigger(prev, nextMention)));
      if ((skillOptions?.length ?? 0) > 0) {
        setSlash((prev) => (nextSlash ? (nextMention ? (prev.open ? SHUT : prev) : nextSlash) : prev.open ? SHUT : prev));
      }
    },
    [skillOptions],
  );

  const focusCaret = React.useCallback((position: number) => {
    window.requestAnimationFrame(() => {
      const node = fieldRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(position, position);
    });
  }, []);

  const handleInput = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
    onChange(event.target.value);
    refreshTriggers(event.target);
  };

  const acceptMention = (option: MentionOption) => {
    const node = fieldRef.current;
    const caret = node?.selectionStart ?? value.length;
    const cut = mention.open ? Math.max(0, Math.min(mention.start, value.length)) : caret;
    onChange(`${value.slice(0, cut)}${value.slice(caret)}`);
    const already = mentions.some((item) => item.type === option.type && item.id === option.id);
    if (!already) {
      onMentionsChange([...mentions, { type: option.type, id: option.id, label: option.label }]);
    }
    setMention(SHUT);
    focusCaret(cut);
  };

  const dropMention = (target: MentionRef) => {
    onMentionsChange(mentions.filter((item) => !(item.type === target.type && item.id === target.id)));
  };

  const startMentionAtCaret = () => {
    const node = fieldRef.current;
    const caret = node?.selectionStart ?? value.length;
    onChange(`${value.slice(0, caret)}@${value.slice(caret)}`);
    setSlash(SHUT);
    setMention({ open: true, query: "", start: caret });
    focusCaret(caret + 1);
  };

  const acceptSkill = (option: SkillOption) => {
    const node = fieldRef.current;
    const caret = node?.selectionStart ?? value.length;
    const cut = slash.open ? Math.max(0, Math.min(slash.start, value.length)) : caret;
    const sample = tr(option.prompt);
    const remainder = value.slice(0, cut) + value.slice(caret);
    let nextValue: string;
    if (option.chapterOperation) {
      const body = requestedChapterTool(remainder) ? remainder.replace(/^\s*[^:\n：]+[:：]\s*/, "") : remainder.trimStart();
      nextValue = sample + body;
    } else {
      nextValue = `${value.slice(0, cut)}${sample}${value.slice(caret)}`;
    }
    onChange(nextValue);
    setSlash(SHUT);
    focusCaret(option.chapterOperation ? nextValue.length : cut + sample.length);
  };

  const chooseSkillFromPanel = (option: SkillOption) => {
    acceptSkill(option);
    onModeChange("chat");
  };

  const visibleSkills = React.useMemo(() => {
    const all = skillOptions ?? [];
    const needle = slash.query.trim().toLowerCase();
    if (!needle) return all;
    return all.filter((option) => {
      const label = tr(option.label).toLowerCase();
      return option.label.toLowerCase().includes(needle) || label.includes(needle);
    });
  }, [skillOptions, slash.query, tr]);

  const skillPanelOpen = mode === "skill" && (skillOptions?.length ?? 0) > 0;

  const halt = (event: { preventDefault: () => void }): void => { event.preventDefault(); };

  const onFieldKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter") {
      const plainEnter = !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;
      if (!plainEnter) return;
      const midCompose = composingRef.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === COMPOSING_ENTER;
      if (midCompose) return;
      if (slash.open) {
        const head = visibleSkills[0];
        if (head) {
          halt(event);
          acceptSkill(head);
        }
        return;
      }
      if (mention.open) {
        halt(event);
        pickFirstRef.current?.();
        return;
      }
      halt(event);
      if (!streaming && !sending && !disabled) onSend();
      return;
    }
    if (event.key !== "Escape") return;
    if (mention.open) {
      halt(event);
      setMention(SHUT);
      return;
    }
    if (slash.open) {
      halt(event);
      setSlash(SHUT);
      return;
    }
    if (skillPanelOpen) {
      halt(event);
      onModeChange("chat");
    }
  };

  const styleMenu = React.useMemo<DropdownItem[]>(() => {
    const rows: DropdownItem[] = STYLE_OPTIONS.map((option) => ({
      label: (
        <span className='gap-2 justify-between items-center w-full flex'>
          <span>{tr(option.label)}</span>
          <span className='text-ink-4 text-[10px]'>{tr(option.hint)}</span>
        </span>
      ),
      icon: style === option.value ? <Check className='size-3.5' /> : undefined,
      onSelect: () => onStyleChange?.(option.value),
    }));
    rows.push({ separator: true });
    rows.push({ label: tr("清除文风"), disabled: !style, onSelect: () => onStyleChange?.(null) });
    return rows;
  }, [onStyleChange, style, tr]);

  const quotedLength = includeSelection ? selectedText.trim().length : 0;
  const prompt = placeholder ?? tr("说说想写什么，或选一段文字交给我…");
  const locked = disabled || sending;
  const actionClass = 'shadow-none px-3 rounded-xl whitespace-nowrap justify-center shrink-0 min-h-8 ml-1';

  return (
    <div className={cn('pt-3 pb-4 px-4 bg-surface border-line/60 border-t relative', className)} style={{ paddingBottom: "max(1rem, var(--yf-bottom-pad, 0px), env(safe-area-inset-bottom, 0px))" }}>
      {mention.open && (
        <MentionPicker novelId={novelId} chapterId={chapterId} query={mention.query} onPick={acceptMention}
          onClose={() => setMention(SHUT)} onRegisterFirstOption={(pick) => { pickFirstRef.current = pick; }} />
      )}

      {slash.open && visibleSkills.length > 0 && (
        <div className='z-20 left-2 right-2 border-line bg-surface p-1 mb-1 absolute bottom-full overflow-hidden rounded-md border shadow-float rise-in'>
          <p className='text-ink-4 text-[10.5px] py-1 px-2'>{tr("选择技能（会填入输入框）")}</p>
          <SkillPickerList options={visibleSkills} onChoose={acceptSkill} variant="popup" />
        </div>
      )}

      {mentions.length > 0 && (
        <div className='gap-1 flex-wrap flex mb-1.5'>
          {mentions.map((item) => (
            <span key={mentionKey(item)} className='text-[11px] text-ink-2 border-line bg-surface-2 px-2 py-0.5 max-w-[190px] border rounded-full inline-flex items-center gap-1'>
              <span className='shrink-0 text-ink-4 dark:text-ink-3'>{tr(MENTION_TYPE_LABEL[item.type])}</span>
              <span className="truncate">{item.label}</span>
              <button type="button" aria-label={tr("移除引用：{label}", { label: item.label })} onClick={() => dropMention(item)}
                className='shrink-0 text-ink-4 dark:text-ink-3 hover:text-danger transition-colors'>
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      <div className='border border-line-strong/70 bg-paper/45 px-3 py-2.5 dark:bg-paper/50 rounded-2xl transition-colors duration-150 focus-within:border-jade/45 focus-within:ring-2 focus-within:ring-jade/5 shadow-[0_3px_16px_-12px_rgba(32,29,24,0.15)]'>
        {task && (
          <div className='gap-1 flex-wrap flex mb-1.5'>
            <span className='border border-accent/35 bg-accent-soft/60 px-2 py-0.5 text-[11px] font-medium text-accent max-w-full rounded-md inline-flex items-center gap-1'
              title={task.hint ?? tr("任务：{label}", { label: tr(task.label) })}>
              <span className="truncate">{tr("任务：{label}", { label: tr(task.label) })}</span>
              {onClearTask && (
                <button type="button" aria-label={tr("移除任务")} onClick={onClearTask} className='shrink-0 text-ink-4 hover:text-danger'>
                  <X className="size-3" />
                </button>
              )}
            </span>
          </div>
        )}

        {quotedLength > 0 && (
          <div className='gap-2 justify-end items-center flex mb-1'>
            <span className='min-w-0 truncate text-jade text-[10.5px]' title={selectedText}>
              {tr("将引用选中正文 · {count} 字", { count: quotedLength })}
            </span>
          </div>
        )}

        {skillPanelOpen && !slash.open && (
          <div className='rounded-sm border-line bg-surface p-1 mb-1.5 border rise-in'>
            <p className='text-ink-4 text-[10.5px] py-0.5 px-1.5'>{tr("选一个技能填入输入框（可改完再发送）")}</p>
            <SkillPickerList options={skillOptions ?? []} onChoose={chooseSkillFromPanel} variant="inline" />
          </div>
        )}

        <textarea ref={fieldRef} value={value} rows={1} onChange={handleInput} onKeyDown={onFieldKeyDown}
          onCompositionStart={() => { composingRef.current = true; }} onCompositionEnd={() => { composingRef.current = false; }}
          onBlur={() => { composingRef.current = false; }} onClick={(event) => refreshTriggers(event.currentTarget)}
          onSelect={(event) => refreshTriggers(event.currentTarget)} placeholder={prompt} aria-label={tr("输入消息")}
          className='block min-h-[60px] max-h-[160px] w-full resize-none bg-transparent px-0.5 py-1 text-[13.5px] leading-6 text-ink outline-none scroll-thin placeholder:text-ink-4 dark:placeholder:text-ink-3' />

        <div className='gap-1 items-center min-w-0 flex mt-1'>
          {modelSlot && <span className='overflow-hidden shrink max-w-[42%] min-w-0'>{modelSlot}</span>}
          {editorialSlot}
          {onStyleChange && (
            <Dropdown width={210} items={styleMenu} trigger={
              <span title={style ? tr("文风 · {style}", { style: tr(style) }) : tr("文风")}
                className='inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-line bg-surface px-1.5 text-[11px] text-ink-3 transition-colors duration-150 hover:border-accent/30 hover:text-ink'>
                <Palette className='shrink-0 size-3' />
                <ChevronDown className='shrink-0 size-2.5' />
              </span>
            } />
          )}
          <IconButton label={tr("引用资料")} size="sm" onClick={startMentionAtCaret} disabled={disabled || streaming}>
            <AtSign className="size-3.5" />
          </IconButton>
          {onOpenContext && (
            <IconButton label={tr("档案与上下文")} size="sm" onClick={onOpenContext}>
              <BookMarked className="size-3.5" />
            </IconButton>
          )}
          <span className="flex-1" />
          {streaming ? (
            <Button variant="danger" size="sm" icon={<Square className="size-3" />} onClick={onStop} className={actionClass}>
              {tr("停止")}
            </Button>
          ) : (
            <Button variant="primary" size="sm" icon={<Send className="size-3" />} onClick={onSend} disabled={locked || !value.trim()} className={actionClass}>
              {sending ? tr("准备中…") : tr("发送")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
