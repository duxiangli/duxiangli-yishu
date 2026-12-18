"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, Plus, Sparkles, Trash2, TriangleAlert } from "lucide-react";
import { Badge, Button, Card, IconButton, Input, Skeleton, Textarea, useToast, type BadgeTone } from "@/components/ui/kit";
import { t, useLocale, useT, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";
import type { AiFeature, Chapter, ID, Volume } from "@/lib/types";
import { AiAssistButton, AiAssistSheet } from "./ai-assist";

export interface StringListEditorProps {
  items: string[]; onChange: (items: string[]) => void;
  placeholder?: string; addLabel?: string; emptyHint?: ReactNode;
  ai?: { feature: AiFeature; novelId: ID; chapterId?: ID | null; field: string };
}

function volumeRanks(volumes: VolumeKey[]): Map<string, number> {
  const map = new Map<string, number>();
  volumes.forEach((item) => map.set(item.id, item.orderIndex));
  return map;
}

export const PageHeader = (props: { title: ReactNode; badge?: ReactNode; description?: ReactNode; actions?: ReactNode; className?: string }) => (
  <header className={cn("gap-x-6 justify-between items-end flex-wrap flex gap-y-3", props.className)}>
    <div className="min-w-0">
      <div className="items-center flex-wrap flex gap-2">
        <h1 className="font-semibold text-[22px] font-serif text-ink">{props.title}</h1>
        {props.badge}
      </div>
      {props.description ? <p className="text-[13px] max-w-3xl mt-1 text-ink-3">{props.description}</p> : null}
    </div>
    {props.actions ? <div className="items-end flex-wrap flex gap-2">{props.actions}</div> : null}
  </header>
);

export interface AiTextFieldProps {
  className?: string;
  ai?: boolean;
  hint?: ReactNode;
  placeholder?: string;
  rows?: number;
  field: string;
  chapterId?: ID | null;
  novelId: ID;
  feature: AiFeature;
  onChange: (value: string) => void;
  value: string;
  label: ReactNode;
}

const ROW_FLEX = "flex flex-wrap items-center gap-2";
const MUTED = "text-[11.5px] leading-relaxed text-ink-3";

export const StatCard = (props: { label: ReactNode; value: ReactNode; hint?: ReactNode; accent?: "accent" | "jade" | "gold"; loading?: boolean }) => (
  <Card padded={false} className="px-3.5 rounded-2xl min-w-0 py-2.5">
    <p className="text-[11px] truncate text-ink-3">{props.label}</p>
    {props.loading
      ? <Skeleton className="h-6 mt-1 w-12" />
      : <p className={cn("font-semibold text-[20px] font-serif truncate mt-0.5 tabular-nums", props.accent ? STAT_TONES[props.accent] : "text-ink")}>{props.value}</p>}
    {props.hint ? <p className="text-[11px] truncate mt-0.5 text-ink-3">{props.hint}</p> : null}
  </Card>
);

export const SaveBar = (props: { dirty: boolean; saving: boolean; onSave: () => void; hint?: ReactNode; children?: ReactNode }) => {
  const translate = useT();
  return (
    <div className="justify-between items-center flex-wrap flex gap-2">
      <div className="text-[11.5px] gap-2 items-center min-w-0 flex text-ink-3">
        {props.dirty ? <Badge tone="gold">{translate("未保存")}</Badge> : <Badge tone="default">{translate("已保存")}</Badge>}
        {props.hint ? <span className="truncate">{props.hint}</span> : null}
        {props.children}
      </div>
      <Button variant="primary" size="sm" disabled={!props.dirty} loading={props.saving} icon={<Check className="size-3.5" />} onClick={props.onSave}>{translate("保存")}</Button>
    </div>
  );
};


export const TagsInput = (props: { label?: ReactNode; value: string[]; onChange: (value: string[]) => void; placeholder?: string; hint?: ReactNode }) => {
  const translate = useT();
  const separator = useLocale() === "en" ? ", " : "、";
  const joined = props.value.join(separator);
  const [text, setText] = useState(joined);
  const synced = useRef(joined);
  useEffect(() => { if (joined !== synced.current) { synced.current = joined; setText(joined); } }, [joined]);
  const { label, hint, placeholder = "用逗号或顿号分隔" } = props;
  return (
    <Input
      label={typeof label === "string" ? translate(label) : label}
      hint={typeof hint === "string" ? translate(hint) : hint}
      value={text}
      placeholder={translate(placeholder)}
      onChange={(event) => {
        const next = event.target.value;
        setText(next); synced.current = next; props.onChange(parseTags(next));
      }}
    />
  );
};

const ROLE_TONES: Array<[string, BadgeTone]> = [["protagonist", "accent"], ["antagonist", "danger"], ["supporting", "jade"], ["mentor", "gold"], ["ensemble", "default"], ["other", "default"]];
const CATEGORY_TONES: Array<[string, BadgeTone]> = [["power", "accent"], ["faction", "gold"], ["item", "default"], ["rule", "accent"], ["history", "gold"], ["custom", "default"]];
export const ROLE_BADGE_TONE: Record<string, BadgeTone> = Object.fromEntries(ROLE_TONES);
export const CATEGORY_BADGE_TONE: Record<string, BadgeTone> = Object.fromEntries(CATEGORY_TONES);

const BULLET = /^\s*(?:[-*+•·]|\d+[.)、])\s*/;

export function unwrapEntity<T>(input: T | { item: T }): T {
  const boxed = input as { item?: T } | null;
  if (boxed === null || typeof input !== "object" || !("item" in (input as object))) return input as T;
  return boxed.item === undefined ? (input as T) : boxed.item;
}

export const InlineError = ({ message, onRetry }: { message: string; onRetry?: () => void }) => {
  const translate = useT();
  return (
    <div className="text-[12.5px] py-2 px-3.5 bg-danger/10 border-danger/30 border rounded-xl gap-2 items-start flex text-danger">
      <TriangleAlert className="size-4 mt-0.5 shrink-0" />
      <span className="flex-1 min-w-0">{message}</span>
      {onRetry ? <Button variant="ghost" size="sm" className="px-2 h-6 text-danger" onClick={onRetry}>{translate("重试")}</Button> : null}
    </div>
  );
};

export const splitAiLines = (input: string): string[] =>
  input.split(/\r?\n/).map((line) => line.replace(BULLET, "").trim()).filter((line) => line.length > 0);

interface VolumeOrder { id: string; orderIndex: number }
type OrderedChapter = { volumeId: string | null; orderIndex: number };
type VolumeKey = Pick<Volume, "id" | "orderIndex">;

export const useErrorToast = (error: string | null | undefined, title = "加载失败"): void => {
  const translate = useT();
  const toast = useToast().toast;
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (!error) { shown.current = null; return; }
    if (shown.current === error) return;
    shown.current = error;
    toast({ tone: "error", title: translate(title), description: error });
  }, [error, title, toast, translate]);
};

const STAT_TONES: Record<"accent" | "jade" | "gold", string> = { accent: "text-accent", jade: "text-jade", gold: "text-gold" };

const TITLE_PREFIX = new RegExp("^第[\\s0-9〇零一二三四五六七八九十百千两]+[章回节]" + "[\\s·、,，.。:：\\-—]*");

export const PanelCard = (props: {
  title: ReactNode; icon?: ReactNode; description?: ReactNode; actions?: ReactNode;
  children: ReactNode; footer?: ReactNode; className?: string; bodyClassName?: string;
}) => (
  <Card padded={false} className={cn("overflow-visible flex-col min-w-0 flex yf-document-section rounded-2xl", props.className)}>
    <header className="px-4 border-line border-b gap-2 justify-between items-start flex yf-document-section-heading py-3">
      <div className="min-w-0">
        <h2 className="font-semibold text-[14px] gap-1.5 items-center flex text-ink">
          {props.icon ? <span className="text-ink-3">{props.icon}</span> : null}
          <span className="truncate">{props.title}</span>
        </h2>
        {props.description ? <p className={cn("mt-0.5", MUTED)}>{props.description}</p> : null}
      </div>
      {props.actions ? <div className="items-center shrink-0 flex gap-1">{props.actions}</div> : null}
    </header>
    <div className={cn("px-4 flex-1 min-w-0 py-3.5", props.bodyClassName)}>{props.children}</div>
    {props.footer ? <footer className="px-4 border-line border-t py-2.5">{props.footer}</footer> : null}
  </Card>
);

export const AiTextField = (props: AiTextFieldProps) => {
  const translate = useT();
  const controlId = useId();
  const { label, placeholder, hint, ai = true, rows = 3 } = props;
  return (
    <div className={cn("min-w-0", props.className)}>
      <div className="justify-between items-center flex mb-1.5 gap-2">
        <label htmlFor={controlId} className="font-medium text-[13px] text-ink-2">{typeof label === "string" ? translate(label) : label}</label>
        {ai ? (
          <AiAssistButton feature={props.feature} novelId={props.novelId} chapterId={props.chapterId} field={props.field} value={props.value} onAdopt={(text) => props.onChange(text)} />
        ) : null}
      </div>
      <Textarea id={controlId} rows={rows} value={props.value} placeholder={typeof placeholder === "string" ? translate(placeholder) : placeholder} className="min-h-0" onChange={(event) => props.onChange(event.target.value)} />
      {hint ? <p className={cn("mt-1", MUTED)}>{typeof hint === "string" ? translate(hint) : hint}</p> : null}
    </div>
  );
};

function StringListRow({ index, total, value, placeholder, translate, onChange, onMove, onRemove }: {
  index: number;
  total: number;
  value: string;
  placeholder?: string;
  translate: Translate;
  onChange: (value: string) => void;
  onMove: (offset: number) => void;
  onRemove: () => void;
}) {
  return (
    <div className="items-start flex gap-1">
      <span className="text-[11px] text-center pt-2 shrink-0 w-4 text-ink-3">{index + 1}</span>
      <Textarea rows={1} value={value} placeholder={placeholder} className="text-[13px] min-h-8" onChange={(event) => onChange(event.target.value)} />
      <IconButton label={translate("上移")} size="sm" disabled={index === 0} onClick={() => onMove(-1)}><ArrowUp className="size-3.5" /></IconButton>
      <IconButton label={translate("下移")} size="sm" disabled={index === total - 1} onClick={() => onMove(1)}><ArrowDown className="size-3.5" /></IconButton>
      <IconButton label={translate("删除")} size="sm" onClick={onRemove}><Trash2 className="size-3.5" /></IconButton>
    </div>
  );
}

export const StringListEditor = (props: StringListEditorProps) => {
  const translate = useT();
  const [aiOpen, setAiOpen] = useState(false);
  const { items, onChange } = props;
  const move = (index: number, offset: number) => {
    const target = index + offset;
    if (target < 0 || target >= items.length) return;
    const next = items.slice();
    next[index] = items[target]; next[target] = items[index];
    onChange(next);
  };
  const emptyHint = props.emptyHint ?? translate("还没有内容，先添加一条。");
  const addRow = () => onChange([...items, ""]);
  return (
    <div className="space-y-2">
      {items.length === 0 ? (
        <p className="text-[12px] py-2.5 px-3 border-line border-dashed border rounded-xl text-ink-3">{emptyHint}</p>
      ) : (
        <div className="space-y-1.5">
          {items.map((item, index) => (
            <StringListRow
              key={index}
              index={index}
              total={items.length}
              value={item}
              placeholder={props.placeholder}
              translate={translate}
              onChange={(value) => onChange(items.map((row, at) => (at === index ? value : row)))}
              onMove={(offset) => move(index, offset)}
              onRemove={() => onChange(items.filter((_, at) => at !== index))}
            />
          ))}
        </div>
      )}
      <div className={ROW_FLEX}>
        <Button onClick={addRow} variant="subtle" size="sm" icon={<Plus className="size-3.5" />}>{props.addLabel ?? translate("添加一条")}</Button>
        {props.ai ? (
          <>
            <Button variant="ghost" size="sm" className="text-accent" icon={<Sparkles className="size-3.5" />} onClick={() => setAiOpen(true)}>{translate("AI 补充")}</Button>
            <AiAssistSheet
              open={aiOpen} onClose={() => setAiOpen(false)} title={translate("AI 补充 · {field}", { field: props.ai.field })}
              feature={props.ai.feature} novelId={props.ai.novelId} chapterId={props.ai.chapterId}
              instruction={"请为「" + props.ai.field + "」补充若干条内容，每行一条，" + "用短句，不要编号，也不要解释。"}
              targets={[{ value: "append", label: props.ai.field }]}
              onAdopt={(text) => onChange([...items, ...splitAiLines(text)])}
              adoptHint={translate("已追加到列表，记得点击保存。")}
            />
          </>
        ) : null}
      </div>
    </div>
  );
};

export const sortChaptersByVolume = <T extends OrderedChapter>(rows: T[], volumes: VolumeKey[]): T[] => {
  const ranks = volumeRanks(volumes);
  const rankOf = (row: T) => {
    if (!row.volumeId) return -1;
    const found = ranks.get(row.volumeId);
    return found === undefined ? Number.MAX_SAFE_INTEGER : found;
  };
  return rows
    .map((row, order) => ({ row, order, rank: rankOf(row) }))
    .sort((a, b) => a.rank - b.rank || a.row.orderIndex - b.row.orderIndex || a.order - b.order)
    .map((item) => item.row);
};

export const parseTags = (input: string): string[] => {
  const seen = new Set<string>();
  input.split(/[,，、;；\s]+/).forEach((piece) => { const clean = piece.trim(); if (clean) seen.add(clean); });
  return Array.from(seen);
};

export const reindexChaptersByVolume = <T extends OrderedChapter>(rows: T[], volumes: VolumeOrder[]): T[] =>
  sortChaptersByVolume(rows, volumes).map((row, index) => ({ ...row, orderIndex: index }));

export const stripChapterNumber = (raw: string, translate: Translate = t): string => {
  const source = raw || "";
  const cleaned = source.replace(TITLE_PREFIX, "").trim();
  if (cleaned) return cleaned;
  return source || translate("未命名章节");
};

export const PanelSkeleton = ({ rows = 3, className }: { rows?: number; className?: string }) => (
  <Card className={cn("rounded-2xl space-y-2.5", className)}>
    {Array.from({ length: rows }, (_, index) => <Skeleton key={index} className={cn("h-4", index % 3 === 0 ? "w-full" : index % 3 === 1 ? "w-4/5" : "w-3/5")} />)}
  </Card>
);

export const chapterRefLabel = (chapter: Pick<Chapter, "orderIndex" | "title">, translate: Translate = t): string =>
  translate("第 {order} 章 · {title}", { title: stripChapterNumber(chapter.title, translate), order: chapter.orderIndex + 1 });
