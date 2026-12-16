"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, Plus, Sparkles, Trash2, TriangleAlert } from "lucide-react";
import { Badge, Button, Card, IconButton, Input, Skeleton, Textarea, useToast, type BadgeTone } from "@/components/ui/kit";
import { useLocale, useT, t, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";
import type { Chapter, ID, Volume, AiFeature } from "@/lib/types";
import { AiAssistButton, AiAssistSheet } from "./ai-assist";

/* ------------------------------- 排序与章号工具 ------------------------------- */

interface VolumeOrder {
  id: string;
  orderIndex: number;
}

export function sortChaptersByVolume<T extends { volumeId: string | null; orderIndex: number }>(
  chapters: T[], volumes: Pick<Volume, "id" | "orderIndex">[],
): T[] {
  const volumeRank = new Map(volumes.map((volume) => [volume.id, volume.orderIndex]));
  const weightOf = (chapter: T) => (chapter.volumeId ? volumeRank.get(chapter.volumeId) ?? Number.MAX_SAFE_INTEGER : -1);
  return chapters
    .map((chapter, position) => ({ chapter, position }))
    .sort((left, right) => {
      const volumeDelta = weightOf(left.chapter) - weightOf(right.chapter);
      if (volumeDelta !== 0) return volumeDelta;
      const localDelta = left.chapter.orderIndex - right.chapter.orderIndex;
      return localDelta !== 0 ? localDelta : left.position - right.position;
    })
    .map((entry) => entry.chapter);
}

export function reindexChaptersByVolume<T extends { volumeId: string | null; orderIndex: number }>(
  chapters: T[], volumes: VolumeOrder[],
): T[] {
  const ordered = sortChaptersByVolume(chapters, volumes);
  return ordered.map((chapter, index) => ({ ...chapter, orderIndex: index }));
}

const TITLE_NUMBER_PREFIX = /^第[\s0-9〇零一二三四五六七八九十百千两]+[章回节][\s·、,，.。:：\-—]*/;

export function stripChapterNumber(title: string, translate: Translate = t): string {
  const raw = title || "";
  const cleaned = raw.replace(TITLE_NUMBER_PREFIX, "").trim();
  if (cleaned.length > 0) return cleaned;
  return raw.length > 0 ? raw : translate("未命名章节");
}

export function chapterRefLabel(chapter: Pick<Chapter, "orderIndex" | "title">, translate: Translate = t): string {
  const labelTitle = stripChapterNumber(chapter.title, translate);
  return translate("第 {order} 章 · {title}", { order: chapter.orderIndex + 1, title: labelTitle });
}

export function splitAiLines(text: string): string[] {
  const result: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const normalized = line.replace(/^\s*(?:[-*+•·]|\d+[.)、])\s*/, "").trim();
    if (normalized.length > 0) result.push(normalized);
  }
  return result;
}

export function parseTags(text: string): string[] {
  const unique = new Set<string>();
  for (const piece of text.split(/[,，、;；\s]+/)) {
    const value = piece.trim();
    if (value.length > 0) unique.add(value);
  }
  return Array.from(unique);
}

export function useErrorToast(error: string | null | undefined, title = "加载失败"): void {
  const translate = useT();
  const box = useToast();
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (!error) {
      shown.current = null;
      return;
    }
    if (shown.current === error) return;
    shown.current = error;
    box.toast({ title: translate(title), description: error, tone: "error" });
  }, [error, title, box, translate]);
}

export function unwrapEntity<T>(value: T | { item: T }): T {
  if (value && typeof value === "object" && "item" in value) {
    const candidate = (value as { item?: T }).item;
    if (candidate !== undefined) return candidate;
  }
  return value as T;
}

export const ROLE_BADGE_TONE: Record<string, BadgeTone> = {
  protagonist: "accent", antagonist: "danger", supporting: "jade",
  mentor: "gold", ensemble: "default", other: "default",
};

export const CATEGORY_BADGE_TONE: Record<string, BadgeTone> = {
  power: "accent", faction: "gold", item: "default",
  rule: "accent", history: "gold", custom: "default",
};

/* ------------------------------- 版式组件 ------------------------------- */

export function PageHeader(props: {
  title: ReactNode;
  badge?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  const { title, badge, description, actions, className } = props;
  return (
    <header className={cn("gap-x-6 gap-y-3 flex flex-wrap items-end justify-between", className)}>
      <div className="min-w-0">
        <div className="flex-wrap items-center gap-2 flex">
          <h1 className="text-[22px] font-semibold leading-tight text-ink font-serif">{title}</h1>
          {badge}
        </div>
        {description ? <p className="max-w-3xl text-[13px] leading-relaxed text-ink-3 mt-1">{description}</p> : null}
      </div>
      {actions ? <div className="flex-wrap items-end gap-2 flex">{actions}</div> : null}
    </header>
  );
}

export function PanelCard(props: {
  title: ReactNode;
  icon?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  const { title, icon, description, actions, children, footer, className, bodyClassName } = props;
  return (
    <Card padded={false} className={cn("flex min-w-0 flex-col overflow-visible yf-document-section", className)}>
      <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3 yf-document-section-heading">
        <div className="min-w-0">
          <h2 className="items-center gap-1.5 text-[14px] font-semibold text-ink flex">
            {icon ? <span className="text-ink-3">{icon}</span> : null}
            <span className="truncate">{title}</span>
          </h2>
          {description ? <p className="text-[11.5px] leading-relaxed text-ink-3 mt-0.5">{description}</p> : null}
        </div>
        {actions ? <div className="shrink-0 items-center gap-1 flex">{actions}</div> : null}
      </div>
      <div className={cn("px-4 py-3.5 min-w-0 flex-1", bodyClassName)}>{children}</div>
      {footer ? <div className="border-line px-4 py-2.5 border-t">{footer}</div> : null}
    </Card>
  );
}

export function StatCard(props: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  accent?: "accent" | "jade" | "gold";
  loading?: boolean;
}) {
  const { label, value, hint, accent, loading } = props;
  const colorClass = accent === "accent" ? "text-accent"
    : accent === "jade" ? "text-jade"
      : accent === "gold" ? "text-gold" : "text-ink";
  return (
    <Card padded={false} className="px-3.5 py-2.5 min-w-0">
      <p className="text-[11px] text-ink-3 truncate">{label}</p>
      {loading
        ? <Skeleton className="h-6 w-12 mt-1" />
        : <p className={cn("font-serif text-[20px] font-semibold leading-tight truncate mt-0.5 tabular-nums", colorClass)}>{value}</p>}
      {hint ? <p className="truncate text-[11px] text-ink-3 mt-0.5">{hint}</p> : null}
    </Card>
  );
}

export function PanelSkeleton(props: { rows?: number; className?: string }) {
  const { rows = 3, className } = props;
  const widths = ["w-full", "w-4/5", "w-3/5"];
  return <Card className={cn("space-y-2.5", className)}>{Array.from({ length: rows }, (_, index) => <Skeleton key={index} className={cn("h-4", widths[index % widths.length])} />)}</Card>;
}

export function InlineError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const translate = useT();
  return (
    <div className="items-start gap-2 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-[12.5px] leading-relaxed text-danger flex">
      <TriangleAlert className="size-4 shrink-0 mt-0.5" />
      <span className="flex-1 min-w-0">{message}</span>
      {onRetry ? <Button variant="ghost" size="sm" className="px-2 text-danger h-6" onClick={onRetry}>{translate("重试")}</Button> : null}
    </div>
  );
}

/* ------------------------------- 字段与列表 ------------------------------- */

export interface AiTextFieldProps {
  label: ReactNode; value: string; onChange: (value: string) => void;
  feature: AiFeature; novelId: ID; chapterId?: ID | null;
  field: string; rows?: number; placeholder?: string;
  hint?: ReactNode; ai?: boolean; className?: string;
}

export function AiTextField(props: AiTextFieldProps) {
  const { label, value, onChange, feature, novelId, chapterId, field, rows = 3, placeholder, hint, ai = true, className } = props;
  const translate = useT();
  const fieldId = useId();
  const heading = typeof label === "string" ? translate(label) : label;
  const prompt = typeof placeholder === "string" ? translate(placeholder) : placeholder;
  const helper = typeof hint === "string" ? translate(hint) : hint;
  return (
    <div className={cn("min-w-0", className)}>
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <label htmlFor={fieldId} className="font-medium text-ink-2 text-[13px]">{heading}</label>
        {ai ? (
          <AiAssistButton
            feature={feature} novelId={novelId} chapterId={chapterId} field={field}
            value={value} onAdopt={(text) => onChange(text)}
          />
        ) : null}
      </div>
      <Textarea id={fieldId} value={value} onChange={(event) => onChange(event.target.value)} rows={rows} placeholder={prompt} className="min-h-0" />
      {hint ? <p className="text-[11.5px] leading-relaxed text-ink-3 mt-1">{helper}</p> : null}
    </div>
  );
}

export function TagsInput(props: {
  label?: ReactNode;
  value: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
  hint?: ReactNode;
}) {
  const { label, value, onChange, placeholder = "用逗号或顿号分隔", hint } = props;
  const translate = useT();
  const locale = useLocale();
  const joiner = locale === "en" ? ", " : "、";
  const serialized = value.join(joiner);
  const [text, setText] = useState(serialized);
  const knownSerialized = useRef(serialized);

  useEffect(() => {
    if (serialized === knownSerialized.current) return;
    knownSerialized.current = serialized;
    setText(serialized);
  }, [serialized]);

  const heading = typeof label === "string" ? translate(label) : label;
  const helper = typeof hint === "string" ? translate(hint) : hint;

  return (
    <Input
      label={heading} hint={helper} value={text} placeholder={translate(placeholder)}
      onChange={(event) => {
        const next = event.target.value;
        setText(next);
        knownSerialized.current = next;
        onChange(parseTags(next));
      }}
    />
  );
}

export interface StringListEditorProps {
  items: string[]; onChange: (items: string[]) => void;
  placeholder?: string; addLabel?: string; emptyHint?: ReactNode;
  ai?: { feature: AiFeature; novelId: ID; chapterId?: ID | null; field: string };
}

export function StringListEditor(props: StringListEditorProps) {
  const { items, onChange, placeholder, addLabel, emptyHint, ai } = props;
  const translate = useT();
  const [aiOpen, setAiOpen] = useState(false);

  const editAt = (index: number, value: string) => {
    const next = items.slice();
    next[index] = value;
    onChange(next);
  };
  const dropAt = (index: number) => onChange(items.filter((_, cursor) => cursor !== index));
  const swapAt = (index: number, step: -1 | 1) => {
    const targetIndex = index + step;
    if (targetIndex < 0 || targetIndex >= items.length) return;
    const next = items.slice();
    [next[index], next[targetIndex]] = [next[targetIndex], next[index]];
    onChange(next);
  };

  return (
    <div className="space-y-2">
      {items.length === 0
        ? <p className="border border-dashed border-line px-3 py-2.5 text-[12px] leading-relaxed text-ink-3 rounded-md">{emptyHint ?? translate("还没有内容，先添加一条。")}</p>
        : (
          <div className="space-y-1.5">
            {items.map((item, index) => (
              <div key={index} className="items-start gap-1 flex">
                <span className="shrink-0 pt-2 text-center text-[11px] tabular-nums text-ink-3 w-4">{index + 1}</span>
                <Textarea value={item} onChange={(event) => editAt(index, event.target.value)} placeholder={placeholder} rows={1} className="text-[13px] min-h-8" />
                <IconButton label={translate("上移")} size="sm" disabled={index === 0} onClick={() => swapAt(index, -1)}><ArrowUp className="size-3.5" /></IconButton>
                <IconButton label={translate("下移")} size="sm" disabled={index === items.length - 1} onClick={() => swapAt(index, 1)}><ArrowDown className="size-3.5" /></IconButton>
                <IconButton label={translate("删除")} size="sm" onClick={() => dropAt(index)}><Trash2 className="size-3.5" /></IconButton>
              </div>
            ))}
          </div>
        )}

      <div className="flex-wrap items-center gap-1.5 flex">
        <Button variant="subtle" size="sm" icon={<Plus className="size-3.5" />} onClick={() => onChange([...items, ""])}>{addLabel ?? translate("添加一条")}</Button>
        {ai ? (
          <>
            <Button variant="ghost" size="sm" className="hover:bg-accent-soft text-accent" icon={<Sparkles className="size-3.5" />} onClick={() => setAiOpen(true)}>{translate("AI 补充")}</Button>
            <AiAssistSheet
              open={aiOpen} onClose={() => setAiOpen(false)}
              title={translate("AI 补充 · {field}", { field: ai.field })} feature={ai.feature} novelId={ai.novelId} chapterId={ai.chapterId}
              instruction={`请为「${ai.field}」补充若干条内容，每行一条，用短句，不要编号，也不要解释。`}
              targets={[{ value: "append", label: ai.field }]}
              onAdopt={(text) => onChange([...items, ...splitAiLines(text)])}
              adoptHint={translate("已追加到列表，记得点击保存。")}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}

export function SaveBar(props: {
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  hint?: ReactNode;
  children?: ReactNode;
}) {
  const { dirty, saving, onSave, hint, children } = props;
  const translate = useT();
  return (
    <div className="flex-wrap items-center justify-between gap-2 flex">
      <div className="min-w-0 items-center gap-2 text-[11.5px] text-ink-3 flex">
        {dirty ? <Badge tone="gold">{translate("未保存")}</Badge> : <Badge tone="default">{translate("已保存")}</Badge>}
        {hint ? <span className="truncate">{hint}</span> : null}
        {children}
      </div>
      <Button
        variant="primary" size="sm" disabled={!dirty} loading={saving} icon={<Check className="size-3.5" />} onClick={onSave}
        className="focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:outline-none"
      >
        {translate("保存")}
      </Button>
    </div>
  );
}
