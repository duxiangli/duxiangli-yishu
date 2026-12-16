"use client";

import { Check, ChevronDown } from "lucide-react";
import { useOnClickOutside } from "@/lib/ui/hooks";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import { localizedAgentName } from "@/lib/ai/agent-display";
import type { AgentDef, AgentId } from "@/lib/types";
import * as React from "react";
import * as visuals from "./utils";

export type AgentPickerProps = {
  value: AgentId;
  onChange: (agentId: AgentId) => void;
  agents: AgentDef[];
  disabled?: boolean;
  className?: string;
};

const visualOf = (candidate: AgentDef) => visuals.AGENT_TINT_CLASS[candidate.tint];
const isCustomAgent = (candidate: AgentDef): boolean => candidate.id === "custom";

interface PickerRowModel {
  candidate: AgentDef;
  palette: visuals.AgentTintStyle;
  active: boolean;
  custom: boolean;
}

function buildPickerRows(roster: AgentDef[], currentId: AgentId): PickerRowModel[] {
  return roster.map((candidate) => ({
    candidate,
    palette: visualOf(candidate),
    active: candidate.id === currentId,
    custom: isCustomAgent(candidate),
  }));
}

function resolveCurrentAgent(roster: AgentDef[], currentId: AgentId): AgentDef | undefined {
  const matched = roster.find((candidate) => candidate.id === currentId);
  return matched ?? roster.at(0);
}

interface AgentGlyphProps {
  candidate: AgentDef;
  palette: visuals.AgentTintStyle;
  padded?: boolean;
}

function AgentGlyph({ candidate, palette, padded = false }: AgentGlyphProps) {
  const classes = [
    'text-[12px] font-serif rounded-sm justify-center items-center shrink-0 size-6 flex',
    palette.avatar,
    padded ? 'mt-0.5' : '',
  ];
  return (
    <span aria-hidden className={cn(...classes)}>
      {visuals.agentInitial(candidate)}
    </span>
  );
}

function SkillChips({ skills, tr }: { skills: string[]; tr: (key: string) => string }) {
  if (skills.length === 0) return null;
  const visibleSkills = skills.slice(0, 3);
  return (
    <span className='gap-1 flex-wrap flex mt-1'>
      {visibleSkills.map((skill) => (
        <span key={skill} className='text-[10px] py-0.5 px-1.5 rounded-full text-ink-3 bg-surface-2'>
          {tr(skill)}
        </span>
      ))}
    </span>
  );
}

function candidateSubtitle(candidate: AgentDef, tr: (key: string) => string): string {
  return `${tr(candidate.role)} · ${tr(candidate.description)}`;
}

export function AgentPicker({ value: currentId, onChange: onAgentChange, agents: roster, disabled: isDisabled = false, className }: AgentPickerProps) {
  const tr = useT();
  const [isOpen, setIsOpen] = React.useState(false);
  const wrapRef = React.useRef<HTMLDivElement | null>(null);
  useOnClickOutside(wrapRef, () => setIsOpen(false));

  const selectedOption = resolveCurrentAgent(roster, currentId);
  if (!selectedOption) return null;
  const palette = visualOf(selectedOption);
  const selectedName = localizedAgentName(selectedOption);

  return (
    <div ref={wrapRef} className={cn("relative", className)}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-label={tr("选择智能体，当前：{name}", { name: selectedName })}
        disabled={isDisabled}
        onClick={() => setIsOpen((previous) => !previous)}
        className='disabled:opacity-60 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:outline-none duration-150 transition-colors text-left py-1.5 px-2 border rounded-md gap-2 items-center w-full flex focus-visible:ring-accent/20 hover:bg-surface-2 bg-surface border-line'
      >
        <AgentGlyph candidate={selectedOption} palette={palette} />
        <span className='flex-1 min-w-0'>
          <span className='gap-1 items-center flex'>
            <span className='font-medium text-[12.5px] truncate text-ink'>{selectedName}</span>
            {isCustomAgent(selectedOption) ? (
              <span className='text-[10px] px-1 border rounded-full shrink-0 text-ink-4 border-line'>{tr("自定义")}</span>
            ) : null}
          </span>
          <span className='text-[10.5px] truncate block mt-0.5 text-ink-4'>{tr(selectedOption.role)}</span>
        </span>
        <ChevronDown className={cn('duration-150 transition-transform shrink-0 size-3.5 text-ink-3', isOpen && "rotate-180")} />
      </button>

      {isOpen ? (
        <div
          role="listbox"
          aria-label={tr("智能体列表")}
          className='p-1 border rounded-md overflow-y-auto max-h-80 mt-1 z-30 top-full right-0 left-0 absolute rise-in shadow-float bg-surface border-line scroll-thin'
        >
          {buildPickerRows(roster, currentId).map(({ candidate, palette, active, custom }) => {
            const tint = palette;
            return (
              <button
                key={candidate.id}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onAgentChange(candidate.id);
                  setIsOpen(false);
                }}
                className={cn(
                  'focus-visible:outline-none duration-150 transition-colors text-left py-1.5 px-2 rounded-sm gap-2 items-start w-full flex',
                  active ? tint.soft : 'focus-visible:bg-surface-2 hover:bg-surface-2',
                )}
              >
                <AgentGlyph candidate={candidate} palette={tint} padded />
                <span className='flex-1 min-w-0'>
                  <span className='gap-1 items-center flex'>
                    <span className={cn('font-medium text-[12.5px] truncate', active ? tint.text : "text-ink")}>
                      {localizedAgentName(candidate)}
                    </span>
                    <span className='text-[10px] shrink-0 text-ink-4'>{candidate.englishName}</span>
                    {custom ? (
                      <span className='text-[10px] px-1 border rounded-full shrink-0 text-ink-4 border-line'>{tr("可配置")}</span>
                    ) : null}
                  </span>
                  <span className='text-[10.5px] truncate block mt-0.5 text-ink-4'>
                    {tr(candidate.role)} · {tr(candidate.description)}
                  </span>
                  <SkillChips skills={candidate.skills} tr={tr} />
                </span>
                {active ? <Check className={cn('shrink-0 size-3.5 mt-1', tint.text)} aria-hidden /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
