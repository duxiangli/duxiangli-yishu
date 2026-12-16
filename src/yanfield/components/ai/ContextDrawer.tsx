"use client";

import { CircleAlert, Layers, RefreshCw } from "lucide-react";
import { MAX_CONTEXT_BUDGET, MAX_OUTPUT_TOKENS, type ContextConfig } from "@/lib/types";
import { Badge, Button, Sheet, Skeleton, Switch } from "@/components/ui/kit";
import { cn, formatNumber, truncate } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import type { ContextPreview, ContextSection } from "./types";
import { CHAPTER_SUMMARY_TOGGLE, resolveContextToggle } from "./utils";
import { BUDGET_OPTIONS, budgetLabel, recommendedContextBudget } from "./model-info";
import * as React from "react";

const MISSING_SECTIONS: ReadonlyArray<readonly [string, string]> = [
  ["novel-outline", "作品总纲"], ["volume-outline", "卷纲"], ["chapter-blueprint", "本章章纲"],
  ["chapter-summaries", "前情摘要"], ["archives", "故事档案"], ["characters", "角色资料"],
  ["world", "世界观设定"], ["foreshadows", "伏笔清单"], ["style", "文风指南"], ["selection", "选中片段"],
];

type RowSection = ContextSection & { fallback?: boolean };

function isSummarySection(section: ContextSection): boolean {
  const text = `${section.id} ${section.label}`.toLowerCase();
  return ["chapter-summaries", "chaptersummaries", "前情摘要", "前情回顾", "章节摘要"].some((token) => text.includes(token));
}

export interface ContextDrawerProps {
  open: boolean; onClose: () => void; data: ContextPreview | null;
  loading?: boolean; error?: string | null; onRefresh: () => void;
  config: ContextConfig; onConfigChange: (config: ContextConfig) => void;
  budget?: number; onBudgetChange?: (budget: number) => void;
  modelContextWindow?: number | null; modelMaxOutputTokens?: number | null;
}

function SummaryRangePicker({ value, onChange }: { value: number; onChange: (next: number) => void }) {
  const tr = useT();
  const options = React.useMemo(() => {
    const values = new Set([1, 2, 3, 5, 8, 10, value]);
    return [...values].filter((entry) => Number.isFinite(entry) && entry > 0).sort((left, right) => left - right);
  }, [value]);
  return (
    <select value={value}
      onChange={(event) => {
        const parsed = Number(event.target.value);
        onChange(Number.isFinite(parsed) && parsed > 0 ? Math.min(10, Math.round(parsed)) : 3);
      }}
      className='dark:[color-scheme:dark] focus-visible:outline-none duration-150 transition-colors text-[11px] py-0.5 px-1.5 border rounded-sm focus-visible:border-accent/50 text-ink-2 bg-surface-2 border-line'>
      {options.map((count) => <option key={count} value={count}>{tr("{count} 章", { count })}</option>)}
    </select>
  );
}

function BudgetDropdown({ value, options, disabled, onChange }: {
  value: number; options: Array<{ value: number; label: string }>; disabled: boolean; onChange: (next: number) => void;
}) {
  const tr = useT();
  return (
    <select id="context-budget" value={value} disabled={disabled}
      onChange={(event) => {
        const parsed = Number(event.target.value);
        if (Number.isFinite(parsed) && parsed >= 0) onChange(Math.round(parsed));
      }}
      title={tr("超出预算的分节会被服务端从低优先级开始丢弃")}
      className={cn(
        'duration-150 transition-colors text-[11px] py-0.5 px-1.5 border rounded-sm text-ink-2 bg-surface border-line',
        'dark:[color-scheme:dark] focus-visible:outline-none focus-visible:border-accent/50',
        disabled && 'opacity-60 cursor-not-allowed',
      )}>
      {options.map((entry) => (
        <option key={entry.value} value={entry.value}>{entry.value === 0 ? tr("由模型决定") : tr(entry.label)}</option>
      ))}
    </select>
  );
}

export function ContextDrawer({
  open, onClose, data, loading = false, error, onRefresh, config, onConfigChange, budget,
  onBudgetChange, modelContextWindow, modelMaxOutputTokens,
}: ContextDrawerProps) {
  const tr = useT();
  const total = data?.totalTokens ?? 0;
  const effectiveBudget = typeof budget === "number" ? budget : (data?.budget ?? 0);
  const percent = effectiveBudget > 0 ? Math.min(100, Math.round((total / effectiveBudget) * 100)) : 0;
  const levelText = percent >= 85 ? "text-danger" : percent >= 60 ? "text-gold" : "text-jade";
  const levelFill = percent >= 85 ? "bg-danger" : percent >= 60 ? "bg-gold" : "bg-jade";
  const suggestedBudget = recommendedContextBudget(modelContextWindow, modelMaxOutputTokens);

  const budgetChoices = React.useMemo(() => {
    const listed = BUDGET_OPTIONS.map((entry) => ({ ...entry }));
    if (suggestedBudget && suggestedBudget <= MAX_CONTEXT_BUDGET && !listed.some((entry) => entry.value === suggestedBudget)) {
      listed.push({ value: suggestedBudget, label: tr("建议 {budget}", { budget: tr(budgetLabel(suggestedBudget)) }) });
    }
    if (listed.some((entry) => entry.value === effectiveBudget)) return listed;
    return [...listed, { value: effectiveBudget, label: tr(budgetLabel(effectiveBudget)) }].sort((left, right) => left.value - right.value);
  }, [effectiveBudget, suggestedBudget, tr]);

  const rows = React.useMemo<RowSection[]>(() => {
    const actualSections: RowSection[] = (data?.sections ?? []).filter(
      (section): section is ContextSection => Boolean(section) && typeof section.id === "string" && section.id.length > 0,
    );
    const existingIds = new Set(actualSections.map((section) => section.id));
    const extras: RowSection[] = MISSING_SECTIONS
      .filter(([id]) => !existingIds.has(id))
      .map(([id, label]) => ({ id, label, tokens: 0, included: false, fallback: true }));
    return [...actualSections, ...extras];
  }, [data]);

  if (!open) return null;

  const sheetFooter = (
    <div className='justify-end flex'>
      <Button variant="secondary" size="sm" icon={<RefreshCw className='size-3' />} loading={loading} onClick={onRefresh}>
        {tr("重新估算")}
      </Button>
    </div>
  );

  return (
    <Sheet open={open} onClose={onClose} title={tr("上下文预览")} width={420} footer={sheetFooter}>
      <div className='p-3 gap-3 flex-col flex'>
        <div className='py-2.5 px-3 border rounded-md bg-surface-2 border-line'>
          <div className='text-[12px] gap-2 justify-between items-center flex'>
            <span className='min-w-0 text-ink-2'>
              {tr("已用")} <span className='tabular-nums font-medium text-ink'>{formatNumber(total)}</span>
              {effectiveBudget > 0 ? tr(" / {budget} tokens", { budget: formatNumber(effectiveBudget) }) : tr(" tokens")}
            </span>
            {effectiveBudget > 0 ? (
              <span className={cn('tabular-nums shrink-0', levelText)}>{percent}%</span>
            ) : (
              <span className='shrink-0 dark:text-ink-3 text-ink-4'>{tr("由模型决定")}</span>
            )}
          </div>
          {effectiveBudget > 0 ? (
            <div className='rounded-full overflow-hidden h-1.5 mt-1.5 bg-surface-3'>
              <div className={cn('duration-300 transition-all rounded-full h-full', levelFill)} style={{ width: `${percent}%` }} />
            </div>
          ) : null}
          <p className='leading-relaxed text-[10px] mt-1.5 dark:text-ink-3 text-ink-4'>
            {tr("仅估算作品资料，不含系统提示和聊天记录。")}
          </p>

          <label className='text-[11px] gap-2 justify-between items-center flex mt-3 text-ink-2'>
            {tr("单次输出上限（0 为自动）")}
            <input type="number" min={0} max={MAX_OUTPUT_TOKENS} step={1} value={config.maxTokens}
              onChange={(event) => {
                const entered = Number(event.target.value);
                if (Number.isFinite(entered)) onConfigChange({ ...config, maxTokens: Math.min(MAX_OUTPUT_TOKENS, Math.max(0, Math.round(entered))) });
              }}
              className='py-1 px-1.5 border rounded-sm w-24 bg-surface border-line' />
          </label>

          <div className='pt-2 border-t gap-2 justify-between items-center flex mt-2 border-line'>
            <label htmlFor="context-budget" className='text-[11px] shrink-0 text-ink-2'>{tr("上下文预算")}</label>
            <BudgetDropdown value={effectiveBudget} options={budgetChoices} disabled={!onBudgetChange || loading}
              onChange={(next) => onBudgetChange?.(next)} />
          </div>

          {modelContextWindow ? (
            <p className={cn(
              'leading-relaxed text-[10.5px] mt-1',
              suggestedBudget && effectiveBudget > suggestedBudget ? "text-gold" : 'dark:text-ink-3 text-ink-4',
            )}>
              {suggestedBudget
                ? tr("当前模型窗口 {window} tokens；建议资料预算不超过 {recommended}。发送时还会检查完整请求及输出预留。", {
                    window: formatNumber(modelContextWindow), recommended: formatNumber(suggestedBudget),
                  })
                : tr("当前模型窗口 {window} tokens。发送时还会检查完整请求及输出预留。", { window: formatNumber(modelContextWindow) })}
            </p>
          ) : (
            <p className='leading-relaxed text-[10.5px] mt-1 dark:text-ink-3 text-ink-4'>
              {tr("当前模型未提供上下文窗口信息，无法预估上限；发送时只能由服务商判断。")}
            </p>
          )}
        </div>

        {error && !data ? (
          <div className='text-[12px] py-2.5 px-3 border rounded-md gap-2 items-start flex text-danger bg-danger/10 border-danger/25'>
            <CircleAlert className='shrink-0 size-3.5 mt-0.5' />
            <span className='break-words flex-1 min-w-0'>{error}</span>
            <Button size="sm" variant="secondary" onClick={onRefresh}>{tr("重试")}</Button>
          </div>
        ) : loading && !data ? (
          <div className='gap-1.5 flex-col flex'>
            {[0, 1, 2, 3, 4].map((slot) => <Skeleton key={slot} className='w-full h-11' />)}
          </div>
        ) : rows.length === 0 ? (
          <div className='text-center py-6 px-3 border rounded-md gap-1.5 items-center flex-col flex bg-surface border-line'>
            <Layers className='size-4 dark:text-ink-3 text-ink-4' />
            <p className='text-[12px] dark:text-ink-2 text-ink-3'>{tr("还没有可装配的上下文")}</p>
            <p className='text-[11px] dark:text-ink-3 text-ink-4'>{tr("补充章节、角色或设定后，这里会显示各分节的 token 占用。")}</p>
          </div>
        ) : (
          <div className='border rounded-md overflow-hidden bg-surface border-line'>
            {rows.map((section) => {
              const isSummary = isSummarySection(section);
              const toggle = isSummary ? CHAPTER_SUMMARY_TOGGLE : resolveContextToggle(section.id, section.label);
              const enabled = toggle ? toggle.get(config) : false;
              const sectionName = tr(section.label || section.id);
              return (
                <div key={section.id} className={cn('last:border-b-0 py-2 px-2.5 border-b border-line', section.fallback && "bg-surface-2/40")}>
                  <div className='gap-2 items-start flex'>
                    <div className='flex-1 min-w-0'>
                      <div className='gap-1.5 items-center flex'>
                        <span className='text-[12.5px] truncate text-ink'>{sectionName}</span>
                        {section.mode ? <Badge tone="default">{tr(section.mode)}</Badge> : null}
                        {section.fallback ? <Badge tone="default">{enabled ? tr("暂无可用内容") : tr("未启用")}</Badge> : null}
                        {section.truncated ? <Badge tone="gold">{tr("已截断")}</Badge> : null}
                        {!toggle && section.included ? <Badge tone="default">{tr("自动包含")}</Badge> : null}
                        <span className='tabular-nums text-[11px] shrink-0 ml-auto dark:text-ink-2 text-ink-3'>
                          {section.tokens > 0 ? `${formatNumber(section.tokens)} tokens` : "—"}
                        </span>
                      </div>

                      {section.text ? (
                        <details className='mt-1 group'>
                          <summary className='transition-colors text-[10.5px] select-none cursor-pointer dark:hover:text-ink-2 dark:text-ink-3 hover:text-ink-2 text-ink-4'>
                            {tr("查看装配内容")}
                          </summary>
                          <pre className='leading-relaxed text-[11px] font-sans py-1.5 px-2 rounded-sm break-words whitespace-pre-wrap overflow-y-auto max-h-40 mt-1 dark:text-ink-2 text-ink-3 bg-surface-2 scroll-thin'>
                            {truncate(section.text, 800)}
                          </pre>
                        </details>
                      ) : null}

                      {isSummary && enabled ? (
                        <label className='text-[10.5px] gap-1.5 items-center flex mt-1.5 dark:text-ink-3 text-ink-4'>
                          <span className='shrink-0'>{tr("携带最近")}</span>
                          <SummaryRangePicker value={config.includeChapterSummaries}
                            onChange={(next) => onConfigChange({ ...config, includeChapterSummaries: next })} />
                          <span>{tr("的情节摘要")}</span>
                        </label>
                      ) : null}

                      {toggle?.hint ? (
                        <p className='leading-relaxed text-[10.5px] mt-1 dark:text-ink-3 text-ink-4'>{tr(toggle.hint)}</p>
                      ) : null}
                    </div>

                    {toggle ? (
                      <div className='pt-0.5 shrink-0'>
                        <Switch aria-label={sectionName} checked={enabled}
                          onChange={(next) => onConfigChange({ ...config, ...toggle.set(config, next) })} />
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })}

            {data?.dropped && data.dropped.length > 0 ? (
              <p className='leading-relaxed text-[10.5px] py-2 px-2.5 dark:text-ink-3 text-ink-4'>
                {tr("预算不足已省略：{list}（可调高上下文预算或关闭部分分节）", { list: data.dropped.join(tr("、")) })}
              </p>
            ) : null}
          </div>
        )}
      </div>
    </Sheet>
  );
}
