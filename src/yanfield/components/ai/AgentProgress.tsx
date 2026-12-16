"use client";
import * as React from "react";
import { Check, CircleAlert, Loader2 } from "lucide-react";
import type { AgentRun, AgentStep } from "@/lib/ai/agent/types";
import { Markdown } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import { countWords } from "@/lib/ui/cn";

const MAJOR_TOOLS: ReadonlySet<string> = new Set([
  "edit_prose",
  "write",
  "write_chapter",
  "propose",
  "propose_cards",
  "delete",
  "organize_materials",
  "split_chapter",
  "move_chapter",
  "rename_chapter",
  "delete_chapter",
  "merge_chapters",
  "move_chapter_blocks",
  "organize_chapters",
]);

const DRAFT_TOOLS: ReadonlySet<string> = new Set(["edit_prose", "write_chapter"]);

function signatureOfStep(step: AgentStep): string {
  const targets = (step.targets ?? [])
    .map((target) => `${target.kind}:${target.changeId ?? target.id}`)
    .join(",");
  return [step.tool ?? "", step.label, targets, step.status].join("|");
}

function showsStep(step: AgentStep): boolean {
  return step.status !== "complete" || MAJOR_TOOLS.has(step.tool ?? "");
}

/** Narrative stays in order; only the active tool's status changes in place. */
export function AgentProgress({
  run,
  compact = false,
  renderTargets,
}: {
  run: AgentRun;
  compact?: boolean;
  renderTargets: (step: AgentStep) => React.ReactNode;
}) {
  const tr = useT();
  const progress = run.status === "aborted" ? [] : run.progress ?? [];
  if (progress.length === 0 && (compact || run.steps.length === 0)) return null;

  const timeline = run.steps.map((step, index, list) => ({
    step,
    index,
    repeated: index > 0 && signatureOfStep(list[index - 1]) === signatureOfStep(step),
  }));
  const summaryTrimmed = run.summary.trim();

  return (
    <div className='py-2 px-1 space-y-2' aria-label={tr("任务进展")}>
      {timeline.map(({ step, index, repeated }) => {
        const notes = progress.filter(
          (entry) => entry.stepIndex === index && (!compact || entry.text.trim() !== summaryTrimmed),
        );
        const hasDraftTool = DRAFT_TOOLS.has(step.tool ?? "");
        const isRunning = step.status === "running";
        const isFailure = step.status === "error" || step.status === "partial";
        const previewText = run.preview ?? "";
        return (
          <React.Fragment key={step.id}>
            {notes.map((entry) => (
              <Markdown
                key={entry.id}
                text={entry.text}
                className='leading-[1.75] text-[12px] break-words text-ink-3'
              />
            ))}
            {!compact && !repeated && showsStep(step) ? (
              <div className='text-[11px] pl-3 border-l-2 text-ink-3 border-accent/20'>
                <div className='gap-1.5 items-center flex'>
                  {isRunning ? (
                    <Loader2 className='animate-spin shrink-0 size-3 text-accent' />
                  ) : isFailure ? (
                    <CircleAlert className='shrink-0 size-3 text-danger' />
                  ) : (
                    <Check className='shrink-0 size-3 text-jade' />
                  )}
                  <span>{tr(step.label)}</span>
                  {isRunning && hasDraftTool && previewText ? (
                    <span className='tabular-nums ml-auto'>
                      {tr("已生成 {count} 字", { count: countWords(previewText) })}
                    </span>
                  ) : null}
                </div>
                {renderTargets(step)}
                {step.status !== "complete" && hasDraftTool && previewText ? (
                  <div
                    aria-label={run.status === "running" ? tr("正文实时预览") : tr("未完成草稿")}
                    className='leading-loose text-[13px] font-serif break-words whitespace-pre-wrap overflow-y-auto max-h-56 mt-2 text-ink-2'
                  >
                    {previewText}
                  </div>
                ) : null}
              </div>
            ) : null}
          </React.Fragment>
        );
      })}
    </div>
  );
}
