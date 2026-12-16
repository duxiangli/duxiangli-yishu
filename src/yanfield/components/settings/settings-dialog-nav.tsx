"use client";

import * as React from "react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";
import type { SettingsSectionKey, SettingsSectionMeta } from "./sections";

export function DialogSectionSidebar({
  sections,
  active,
  onSelect,
}: {
  sections: SettingsSectionMeta[];
  active: SettingsSectionKey;
  onSelect: (key: SettingsSectionKey) => void;
}) {
  const tr = useT();
  return (
    <aside className="scroll-thin hidden w-48 shrink-0 overflow-y-auto border-r border-line p-2.5 @min-[720px]/settings:block">
      <nav className="space-y-0.5" aria-label={tr("设置分区")}>
        {sections.map((entry) => {
          const selected = entry.key === active;
          return (
            <button
              key={entry.key}
              type="button"
              onClick={() => onSelect(entry.key)}
              aria-current={selected ? "page" : undefined}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12.5px] transition-colors",
                selected ? "bg-accent-soft font-medium text-accent" : "text-ink-3 hover:bg-surface-2 hover:text-ink",
              )}
            >
              {entry.icon}
              {tr(entry.label)}
            </button>
          );
        })}
      </nav>
      <p className="mt-4 px-2.5 text-[10.5px] leading-5 text-ink-3">
        {tr("设置是全局的；作品内的提示词与上下文可以在编辑器里单独覆盖。")}
      </p>
    </aside>
  );
}

export function DialogSectionSelect({
  sections,
  active,
  onSelect,
}: {
  sections: SettingsSectionMeta[];
  active: SettingsSectionKey;
  onSelect: (key: SettingsSectionKey) => void;
}) {
  const tr = useT();
  return (
    <div className="border-b border-line px-4 py-2 @min-[720px]/settings:hidden">
      <select
        aria-label={tr("设置分区")}
        value={active}
        onChange={(event) => {
          const picked = sections.find((entry) => entry.key === event.target.value);
          if (picked) onSelect(picked.key);
        }}
        className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12px] text-ink focus-visible:outline-accent"
      >
        {sections.map((entry) => (
          <option key={entry.key} value={entry.key}>{tr(entry.label)}</option>
        ))}
      </select>
    </div>
  );
}
