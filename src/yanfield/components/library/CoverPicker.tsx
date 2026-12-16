"use client";

import * as React from "react";
import { customCoverKey, resolveCoverStyle } from "@/lib/cover";
import { COVER_STYLES } from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";

const SWATCH = "h-7 w-8 rounded-md border border-black/10 shadow-xs transition-transform duration-150 hover:scale-105 sm:h-9 sm:w-11";
const COLOR_BOX = "h-7 w-9 cursor-pointer rounded-sm border border-line bg-transparent p-0.5";

export function CoverPicker({ value, onChange }: { value: string; onChange: (coverKey: string) => void }) {
  const tr = useT();
  const tone = resolveCoverStyle(value);
  const preset = COVER_STYLES[value] ? value : "";
  const gradient = (from: string, to: string) => `linear-gradient(145deg, ${from}, ${to})`;
  const colorInput = (side: "from" | "to") => (
    <input
      type="color" aria-label={side === "from" ? tr("封面起始色") : tr("封面结束色")}
      value={tone[side]}
      onChange={(event) => (side === "from" ? onChange(customCoverKey(event.target.value, tone.to)) : onChange(customCoverKey(tone.from, event.target.value)))}
      className={COLOR_BOX}
    />
  );
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-[13px] font-medium text-ink-2">{tr("封面底色")}</legend>
      <div className="flex flex-wrap gap-1 sm:gap-1.5">
        {Object.entries(COVER_STYLES).map(([key, style]) => (
          <button key={key} type="button" aria-label={tr(style.label)} aria-pressed={preset === key} title={tr(style.label)} onClick={() => onChange(key)}
            className={cn(SWATCH, preset === key && "ring-2 ring-accent ring-offset-2 ring-offset-surface")} style={{ backgroundImage: gradient(style.from, style.to) }} />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-ink-3 sm:mt-2.5 sm:gap-3">
        <span>{tr("自定义")}</span>
        <label className="inline-flex items-center gap-1.5">{tr("起始")}{colorInput("from")}</label>
        <label className="inline-flex items-center gap-1.5">{tr("结束")}{colorInput("to")}</label>
        <span className="inline-flex h-7 min-w-16 items-center justify-center rounded-sm px-2 text-[11px]" style={{ backgroundImage: gradient(tone.from, tone.to), color: tone.ink }}>{tr(tone.label)}</span>
      </div>
    </fieldset>
  );
}
