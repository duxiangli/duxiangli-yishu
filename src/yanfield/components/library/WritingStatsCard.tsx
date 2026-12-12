"use client";

import * as React from "react";
import { BarChart3, Download, Flame, RefreshCw, Target, TrendingUp } from "lucide-react";
import { Badge, Button, Card, Progress, Segmented, Skeleton, useToast } from "@/components/ui/kit";
import { downloadFile } from "@/components/review/download";
import { useApi, useDataChanged } from "@/lib/client/api";
import { getYanfieldLocale, useT, type Translate } from "@/lib/i18n";
import { CHAPTER_STATUS_LABEL, type NovelWritingStats } from "@/lib/types";
import { cn, formatWords } from "@/lib/ui/cn";
import { WritingTrendChart, type WritingTrendPoint } from "@/components/stats/WritingTrendChart";

function errorMessage(cause: unknown, tr: Translate): string {
  return cause instanceof Error ? tr(cause.message) : tr("统计加载失败，请稍后重试。");
}

function Metric({ label, value, hint, icon }: { label: string; value: string; hint: string; icon: React.ReactNode }) {
  return (
    <Card className="min-w-0 rounded-[12px] p-3 sm:rounded-[14px] sm:p-3.5">
      <div className="flex items-center justify-between gap-2 sm:block">
        <span className="flex min-w-0 items-center gap-1 sm:justify-between">
          <span className="order-1 flex size-5 shrink-0 items-center justify-center rounded-sm bg-accent-soft text-accent sm:order-2 sm:size-6">{icon}</span>
          <span className="order-2 truncate text-[10.5px] text-ink-3 sm:order-1 sm:text-[11px]">{label}</span>
        </span>
        <span className="shrink-0 font-serif text-[18px] leading-none text-ink sm:mt-2 sm:block sm:text-[22px]">{value}</span>
      </div>
      <p className="mt-1.5 truncate text-[10px] text-ink-3 sm:mt-2 sm:text-[10.5px]">{hint}</p>
    </Card>
  );
}

export function WritingStatsCard({ novelId, onStats }: { novelId: string; onStats?: (stats: NovelWritingStats | null) => void }) {
  const tr = useT();
  const { toast } = useToast();
  const locale = getYanfieldLocale();
  const [days, setDays] = React.useState(14);
  const [exporting, setExporting] = React.useState<"json" | "csv" | null>(null);
  // 窄屏默认折叠：首屏只留标题 + 今日/近7天摘要，把卷进度与最近章节顶上来
  const [expanded, setExpanded] = React.useState(
    () => typeof window === "undefined" || !window.matchMedia("(max-width: 639px)").matches,
  );
  const api = useApi<NovelWritingStats>(`/api/novels/${encodeURIComponent(novelId)}/stats?days=${days}&locale=${locale}`);
  const stats = api.data;
  useDataChanged(api.refresh, ["chapters", "novels"]);

  React.useEffect(() => {
    onStats?.(stats ?? null);
  }, [onStats, stats]);

  const exportStats = async (format: "json" | "csv") => {
    if (exporting) return;
    setExporting(format);
    try {
      const query = new URLSearchParams({ novelId, days: String(days), locale, format });
      await downloadFile(`/api/stats/export?${query}`, `yanfield-stats.${format}`);
      toast({ title: tr("统计报告已导出"), tone: "success" });
    } catch (cause) {
      toast({ title: tr("统计导出失败"), description: errorMessage(cause, tr), tone: "error" });
    } finally {
      setExporting(null);
    }
  };

  const dailyPoints: WritingTrendPoint[] = (stats?.daily ?? []).map((point) => ({ key: point.date, label: point.date.slice(5), value: point.words }));
  const weeklyPoints: WritingTrendPoint[] = (stats?.weekly ?? []).map((point) => ({ key: point.start, label: `${point.start.slice(5)}–${point.end.slice(5)}`, value: point.words }));

  return (
    <Card className="@container/stats min-w-0 space-y-3 p-3.5 sm:space-y-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-serif text-[17px] font-semibold text-ink"><BarChart3 className="size-4 text-accent" aria-hidden />{tr("写作统计")}</h2>
          {expanded ? <p className="mt-1 text-[11px] leading-5 text-ink-3">{tr("按 UTC 日界统计正文保存后的净变化；旧数据不会伪造历史趋势。")}</p> : null}
        </div>
        <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
          {expanded ? tr("收起") : tr("展开")}
        </Button>
      </div>
      {!expanded ? (
        stats ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-ink-2">
            <span className="tabular-nums">{tr("今日字数")} <b className="font-serif text-[15px] font-semibold text-ink">{formatWords(stats.todayWords)}</b></span>
            <span className="tabular-nums">{tr("近 7 天")} <b className="font-serif text-[15px] font-semibold text-ink">{formatWords(stats.weekWords)}</b></span>
          </div>
        ) : api.loading ? (
          <Skeleton className="h-6 w-40" />
        ) : null
      ) : (
        <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        {/* 窄屏：分段器与刷新同行两端对齐，JSON/CSV 收进等宽两列，杜绝 CSV 单独掉行 */}
        <div className="flex w-full flex-col gap-1.5 sm:w-auto sm:flex-row sm:items-center sm:gap-1.5">
          <div className="flex items-center justify-between gap-1.5 sm:justify-start">
            <Segmented
              value={String(days)}
              onChange={(value) => setDays(Number(value))}
              options={[{ value: "14", label: tr("14 天") }, { value: "30", label: tr("30 天") }]}
            />
            <Button size="sm" variant="ghost" aria-label={tr("刷新统计")} icon={<RefreshCw className={cn("size-3.5", api.loading && "animate-spin")} />} disabled={api.loading} onClick={() => void api.refresh()}>
              <span className="hidden sm:inline">{tr("刷新统计")}</span>
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-1.5 sm:flex sm:items-center">
            <Button size="sm" variant="ghost" className="justify-center" icon={<Download className="size-3.5" />} loading={exporting === "json"} disabled={exporting !== null || !stats || api.loading} onClick={() => void exportStats("json")}>JSON</Button>
            <Button size="sm" variant="ghost" className="justify-center" icon={<Download className="size-3.5" />} loading={exporting === "csv"} disabled={exporting !== null || !stats || api.loading} onClick={() => void exportStats("csv")}>CSV</Button>
          </div>
        </div>
      </div>

      {api.error ? <p role="alert" className="rounded-md border border-danger/25 bg-danger/5 px-3 py-2 text-[12px] text-danger">{api.error}</p> : null}
      {api.loading && !stats ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><Skeleton className="h-28" /><Skeleton className="h-28" /><Skeleton className="h-28" /><Skeleton className="h-28" /></div>
      ) : stats ? (
        <>
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3 @min-[680px]/stats:grid-cols-4">
            <Metric label={tr("今日字数")} value={formatWords(stats.todayWords)} hint={tr("正文净增 {words} 字", { words: formatWords(stats.todayWords) })} icon={<TrendingUp className="size-3.5" aria-hidden />} />
            <Metric label={tr("近 7 天")} value={formatWords(stats.weekWords)} hint={tr("自然周合计")} icon={<BarChart3 className="size-3.5" aria-hidden />} />
            <Metric label={tr("近 30 天")} value={formatWords(stats.monthWords)} hint={tr("自然月窗口合计")} icon={<BarChart3 className="size-3.5" aria-hidden />} />
            <Metric label={tr("连续创作")} value={tr("{count} 天", { count: stats.currentStreak })} hint={tr("最长连续 {count} 天", { count: stats.summary.longestStreak })} icon={<Flame className="size-3.5" aria-hidden />} />
          </div>

          <div className="grid min-w-0 gap-4 @min-[980px]/stats:grid-cols-[minmax(0,1.55fr)_minmax(260px,0.75fr)]">
            <section className="min-w-0 rounded-md border border-line bg-surface-2/40 p-3 sm:p-3.5" aria-labelledby="writing-daily-title">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="writing-daily-title" className="text-[12.5px] font-medium text-ink">{tr("每日写作趋势")}</h3>
                <Badge tone="jade">{tr("有效写作 {count} 天", { count: stats.summary.activeDays })}</Badge>
              </div>
              <WritingTrendChart points={dailyPoints} label={tr("最近 {days} 天每日写作趋势", { days })} className="mt-2" />
            </section>

            <section className="min-w-0 space-y-3 rounded-md border border-line bg-surface-2/40 p-3 sm:p-3.5" aria-labelledby="writing-goal-title">
              <h3 id="writing-goal-title" className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink"><Target className="size-3.5 text-accent" aria-hidden />{tr("写作目标")}</h3>
              <div>
                <div className="flex items-center justify-between gap-2 text-[11px]"><span className="text-ink-3">{tr("全书目标")}</span><span className="text-ink-2">{formatWords(stats.totalWords)} / {formatWords(stats.goal.targetWords)}</span></div>
                <Progress value={stats.goal.totalPercent} max={100} className="mt-1.5" />
              </div>
              <div>
                <div className="flex items-center justify-between gap-2 text-[11px]"><span className="text-ink-3">{tr("今日目标")}</span><span className="text-ink-2">{formatWords(stats.todayWords)} / {formatWords(stats.goal.dailyTargetWords)}</span></div>
                <Progress value={stats.goal.dailyPercent} max={100} tone="gold" className="mt-1.5" />
              </div>
              <p className="text-[11px] leading-5 text-ink-3">
                {stats.goal.estimatedCompletionDate
                  ? tr("按当前日均估算，还需 {count} 天，约 {date} 完成。", { count: stats.goal.estimatedDaysRemaining ?? 0, date: stats.goal.estimatedCompletionDate })
                  : tr("暂无足够写作速度估算完成日期。")}
              </p>
            </section>
          </div>

          <div className="grid min-w-0 gap-4 @min-[760px]/stats:grid-cols-2">
            <section className="min-w-0 rounded-md border border-line bg-surface-2/40 p-3 sm:p-3.5" aria-labelledby="writing-weekly-title">
              <h3 id="writing-weekly-title" className="text-[12.5px] font-medium text-ink">{tr("周趋势")}</h3>
              <WritingTrendChart points={weeklyPoints} label={tr("最近四周写作趋势")} className="mt-2" />
            </section>
            <section className="min-w-0 space-y-3 rounded-md border border-line bg-surface-2/40 p-3 sm:p-3.5" aria-labelledby="chapter-rhythm-title">
              <h3 id="chapter-rhythm-title" className="text-[12.5px] font-medium text-ink">{tr("章节节奏")}</h3>
              <div className="grid grid-cols-3 gap-2 text-center">
                <div><p className="font-serif text-[18px] text-ink">{formatWords(stats.distribution.averageWords)}</p><p className="text-[10px] text-ink-3">{tr("平均章长")}</p></div>
                <div><p className="font-serif text-[18px] text-ink">{formatWords(stats.distribution.medianWords)}</p><p className="text-[10px] text-ink-3">{tr("中位章长")}</p></div>
                <div><p className="font-serif text-[18px] text-ink">{formatWords(stats.distribution.maxWords)}</p><p className="text-[10px] text-ink-3">{tr("最长章节")}</p></div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(stats.distribution.statusCounts).map(([status, count]) => <Badge key={status} tone="default">{tr(CHAPTER_STATUS_LABEL[status as keyof typeof CHAPTER_STATUS_LABEL] ?? status)} · {count}</Badge>)}
              </div>
              <p className="text-[11px] leading-5 text-ink-3">{tr("短章 {short} 章，长章 {long} 章；阈值按当前平均章长的 50% 与 150% 计算。", { short: stats.distribution.shortCount, long: stats.distribution.longCount })}</p>
            </section>
          </div>
        </>
      ) : null}
        </>
      )}
    </Card>
  );
}
