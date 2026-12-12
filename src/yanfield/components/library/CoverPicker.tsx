"use client";

import * as React from "react";
import { customCoverKey, resolveCoverStyle } from "@/lib/cover";
import { COVER_STYLES } from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";

export function CoverPicker({ value, onChange }: { value: string; onChange: (coverKey: string) => void }) {
  const tr = useT();
  const resolved = resolveCoverStyle(value);
  const presetKey = COVER_STYLES[value] ? value : "";

  const setCustom = (from: string, to: string) => {
    onChange(customCoverKey(from, to));
  };

  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-[13px] font-medium text-ink-2">{tr("封面底色")}</legend>
      <div className="flex flex-wrap gap-1 sm:gap-1.5">
        {Object.entries(COVER_STYLES).map(([key, style]) => {
          const selected = presetKey === key;
          return (
            <button
              key={key}
              type="button"
              aria-label={tr(style.label)}
              aria-pressed={selected}
              title={tr(style.label)}
              onClick={() => onChange(key)}
              className={cn(
                "h-7 w-8 rounded-md border border-black/10 shadow-xs transition-transform duration-150 hover:scale-105 sm:h-9 sm:w-11",
                selected && "ring-2 ring-accent ring-offset-2 ring-offset-surface",
              )}
              style={{ backgroundImage: `linear-gradient(145deg, ${style.from}, ${style.to})` }}
            />
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-ink-3 sm:mt-2.5 sm:gap-3">
        <span>{tr("自定义")}</span>
        <label className="inline-flex items-center gap-1.5">
          {tr("起始")}
          <input
            type="color"
            aria-label={tr("封面起始色")}
            value={resolved.from}
            onChange={(event) => setCustom(event.target.value, resolved.to)}
            className="h-7 w-9 cursor-pointer rounded-sm border border-line bg-transparent p-0.5"
          />
        </label>
        <label className="inline-flex items-center gap-1.5">
          {tr("结束")}
          <input
            type="color"
            aria-label={tr("封面结束色")}
            value={resolved.to}
            onChange={(event) => setCustom(resolved.from, event.target.value)}
            className="h-7 w-9 cursor-pointer rounded-sm border border-line bg-transparent p-0.5"
          />
        </label>
        <span
          className="inline-flex h-7 min-w-16 items-center justify-center rounded-sm px-2 text-[11px]"
          style={{
            backgroundImage: `linear-gradient(145deg, ${resolved.from}, ${resolved.to})`,
            color: resolved.ink,
          }}
        >
          {tr(resolved.label)}
        </span>
      </div>
    </fieldset>
  );
}
