"use client";

import { Check, ChevronDown } from "lucide-react";

import { Dropdown, type DropdownItem } from "@/components/ui/kit";
import { cn } from "@/lib/ui/cn";
import { CHAPTER_STATUS_LABEL, type ChapterStatus } from "@/lib/types";
import { useT } from "@/lib/i18n";

type StatusVisual = {
  readonly value: ChapterStatus;
  readonly dotClass: string;
  readonly textClass: string;
};

const STATUS_VISUALS: readonly StatusVisual[] = [
  { value: "draft", dotClass: "bg-ink-4", textClass: "text-ink-3" },
  { value: "revising", dotClass: "bg-gold", textClass: "text-gold" },
  { value: "done", dotClass: "bg-jade", textClass: "text-jade" },
];

function visualMap(pick: (visual: StatusVisual) => string): Record<ChapterStatus, string> {
  return STATUS_VISUALS.reduce<Record<ChapterStatus, string>>((acc, visual) => {
    acc[visual.value] = pick(visual);
    return acc;
  }, {} as Record<ChapterStatus, string>);
}

/** 状态点颜色：草稿灰 / 修改中金 / 定稿玉 */
export const STATUS_DOT_CLASS: Record<ChapterStatus, string> = visualMap((visual) => visual.dotClass);

/** 状态文字颜色（用于徽标） */
export const STATUS_TEXT_CLASS: Record<ChapterStatus, string> = visualMap((visual) => visual.textClass);

interface StatusMenuProps {
  readonly status: ChapterStatus;
  readonly onChange: (status: ChapterStatus) => void;
  readonly disabled?: boolean;
  readonly className?: string;
}

const TRIGGER_CLASS = "inline-flex h-6 items-center gap-1.5 rounded-full border border-line px-2.5 text-[11.5px] font-medium transition-colors duration-150";
const TRIGGER_INTERACTION = "hover:border-line-strong hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-not-allowed disabled:opacity-50";

function StatusOptionLabel({
  visual,
  selected,
  tr,
}: {
  visual: StatusVisual;
  selected: boolean;
  tr: ReturnType<typeof useT>;
}) {
  return (
    <span className="flex w-full items-center gap-2">
      <span aria-hidden className={cn("size-1.5 rounded-full", visual.dotClass)} />
      <span>{tr(CHAPTER_STATUS_LABEL[visual.value])}</span>
      {selected ? (
        <Check aria-hidden className="ml-auto size-3.5 text-accent" />
      ) : null}
    </span>
  );
}

/** 章节状态徽标 + 下拉切换 */
export function StatusMenu({ status, onChange, disabled, className }: StatusMenuProps) {
  const tr = useT();
  const activeVisual = STATUS_VISUALS.find((visual) => visual.value === status) ?? STATUS_VISUALS[0];
  const items: DropdownItem[] = STATUS_VISUALS.map((visual) => ({
    onSelect: () => onChange(visual.value),
    label: <StatusOptionLabel visual={visual} selected={visual.value === status} tr={tr} />,
  }));
  const triggerClass = cn(TRIGGER_CLASS, TRIGGER_INTERACTION, activeVisual.textClass, className);
  const trigger = (
    <button
      type="button"
      disabled={disabled}
      aria-label={tr("切换章节状态")}
      className={triggerClass}
    >
      <span aria-hidden className={cn("size-1.5 rounded-full", activeVisual.dotClass)} />
      {tr(CHAPTER_STATUS_LABEL[status])}
      <ChevronDown aria-hidden className="size-3 opacity-60" />
    </button>
  );
  return <Dropdown align="start" width={168} items={items} trigger={trigger} />;
}
