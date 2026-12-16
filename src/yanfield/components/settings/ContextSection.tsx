"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { RotateCcw, SlidersHorizontal } from "lucide-react";
import { Slider, Switch, Input, Card, Button, Textarea, Segmented, useToast } from "@/components/ui/kit";
import type { OfficialPricing } from "@/lib/ai/official-pricing";
import { pricePeriodLabel, canonicalPricingModel, currentPricePeriod } from "@/lib/ai/deepseek-pricing";
import { useApi, apiGet } from "@/lib/client/api";
import { useT, type Translate } from "@/lib/i18n";
import { MAX_OUTPUT_TOKENS, MAX_CONTEXT_BUDGET, DEFAULT_CONTEXT_CONFIG, type AppSettings, type DashboardStats, type ContextConfig } from "@/lib/types";
import { AiSpendLine } from "@/components/ai/AiSpendLine";
import { BUDGET_OPTIONS } from "@/components/ai/model-info";
import { RagSection } from "./RagSection";
import { StyleAssetsSection } from "./StyleAssetsSection";
import { MemeSettingsCard } from "./MemeSettingsCard";

export interface ContextSectionProps {
  settings: AppSettings | undefined;
  update: (patch: Partial<AppSettings>) => void;
}

type IncludeKey = "includeNovelOutline" | "includeVolumeOutline" | "includeChapterBlueprint" | "includeArchives" | "includeCharacters" | "includeWorld" | "includeForeshadows" | "includeStyleGuide" | "includeSelection";

const INCLUDE_ROWS: { key: IncludeKey; name: string; desc: string }[] = [
  { key: "includeNovelOutline", name: "全书大纲", desc: "主线、主题、结局方向" },
  { key: "includeVolumeOutline", name: "本卷大纲", desc: "当前卷的弧线与关键事件" },
  { key: "includeChapterBlueprint", name: "本章蓝图", desc: "本章目标、冲突、场景节拍" },
  { key: "includeArchives", name: "故事档案", desc: "角色状态、设定变化、数值总账" },
  { key: "includeCharacters", name: "角色卡", desc: "相关角色的档案与关系" },
  { key: "includeWorld", name: "世界设定", desc: "地点卡、体系、势力等硬设定" },
  { key: "includeForeshadows", name: "伏笔账本", desc: "未回收的伏笔与提示" },
  { key: "includeStyleGuide", name: "文风指南", desc: "作品的语气、视角、禁忌词" },
  { key: "includeSelection", name: "当前选中文本", desc: "在编辑器里选中一段再让 AI 处理" },
];

function Sheet({ children, className }: { children: ReactNode; className?: string }) {
  return <Card className={`p-4 ${className ?? ""}`.trim()}>{children}</Card>;
}

function BudgetPicker({ value, onSave }: { value: number; onSave: (next: number) => void }) {
  const tr = useT();
  const selectId = useId();
  const [manual, setManual] = useState(false);
  const [draft, setDraft] = useState(value > 0 ? `${value}` : "");
  const isPreset = BUDGET_OPTIONS.some((entry) => entry.value === value);
  const visible = manual || !isPreset;
  const number = Number(draft);
  const acceptable = draft.length > 0 && Number.isInteger(number) && number >= 1 && number <= MAX_CONTEXT_BUDGET;

  useEffect(() => {
    setDraft(value > 0 ? `${value}` : "");
    setManual(false);
  }, [value]);

  return (
    <div className="space-y-2">
      <div className="flex-wrap items-center justify-between gap-x-5 gap-y-2 flex">
        <label htmlFor={selectId} className="font-medium text-ink text-[12px]">{tr("上下文预算")}</label>
        <select
          id={selectId} value={visible ? "custom" : value}
          className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12px] text-ink focus-visible:outline-accent min-w-32"
          onChange={(event) => {
            const picked = event.target.value;
            setManual(picked === "custom");
            if (picked === "custom") return;
            const amount = Number(picked);
            setDraft(amount > 0 ? picked : "");
            onSave(amount);
          }}
        >
          {BUDGET_OPTIONS.map((entry) => <option key={entry.value} value={entry.value}>{entry.value === 0 ? tr("由模型决定") : `${entry.label} tokens`}</option>)}
          <option value="custom">{tr("自定义")}</option>
        </select>
      </div>
      {visible ? (
        <div className="flex-wrap items-center justify-between gap-2 flex">
          <label htmlFor={`${selectId}-amount`} className="text-ink-3 text-[12px]">{tr("自定义上限（tokens）")}</label>
          <div className="items-center gap-2 flex">
            <input
              id={`${selectId}-amount`} type="number" min={1} step={1} max={MAX_CONTEXT_BUDGET} value={draft}
              className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12px] tabular-nums text-ink focus-visible:outline-accent w-28"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && acceptable) { event.preventDefault(); onSave(number); } }}
            />
            <Button size="sm" variant="secondary" disabled={!acceptable || number === value} onClick={() => onSave(number)}>{tr("应用")}</Button>
          </div>
        </div>
      ) : null}
      {visible && draft !== "" && !acceptable ? <p role="alert" className="text-danger text-[11px]">{tr("请输入 1 到 2,000,000 之间的整数。")}</p> : null}
      <p className="leading-5 text-ink-3 text-[11px]">{tr("超出预算时，优先保留高优先级资料。请求仍受模型窗口限制。")}</p>
    </div>
  );
}

function SpendBlock({ stats, pricing, tr }: { stats: DashboardStats; pricing: AppSettings["aiPricing"]; tr: Translate }) {
  const lines = [
    { prefix: "今日", cached: stats.todayCachedInputTokens, reported: stats.todayCacheReportedInputTokens, prompt: stats.todayPromptTokens, completion: stats.todayCompletionTokens, calls: stats.todayAiCalls },
    { prefix: "累计", cached: stats.aiCachedInputTokens, reported: stats.aiCacheReportedInputTokens, prompt: stats.aiPromptTokens, completion: stats.aiCompletionTokens, calls: stats.aiCalls },
  ];
  return (
    <div className="space-y-1">
      {lines.map((line) => (
        <AiSpendLine
          key={line.prefix} prefix={`${tr(line.prefix)} `} cachedInputTokens={line.cached} cacheReportedInputTokens={line.reported}
          promptTokens={line.prompt} completionTokens={line.completion} calls={line.calls} price={pricing}
        />
      ))}
    </div>
  );
}

function RateEditor({ settings, update, tr, toast }: {
  settings: AppSettings; update: (patch: Partial<AppSettings>) => void; tr: Translate; toast: ReturnType<typeof useToast>["toast"];
}) {
  const pricing = settings.aiPricing;
  const [official, setOfficial] = useState<OfficialPricing | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState("");

  const pullPrice = async () => {
    setLoading(true); setProblem(""); setOfficial(null);
    try { setOfficial(await apiGet<OfficialPricing>("/api/ai/pricing")); }
    catch (error) { setProblem(error instanceof Error ? error.message : tr("官方单价获取失败")); }
    finally { setLoading(false); }
  };

  const useRate = (rate: OfficialPricing["rates"][number]) => {
    update({ aiPricing: { inputPerMillion: rate.inputPerMillion, outputPerMillion: rate.outputPerMillion, cachedInputPerMillion: rate.cachedInputPerMillion } });
    toast({ title: tr("已采用官方单价"), description: tr("{model} · {period} · 已填入普通输入、缓存命中和输出三档单价", { model: official?.model ?? "", period: tr(rate.period) }), tone: "success" });
  };

  const onNumber = (raw: string, fallbackZero: boolean): number | null => {
    const trimmed = raw.trim();
    if (trimmed === "") return fallbackZero ? 0 : null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  };

  const matched = Boolean(official && official.model === settings.models.chat.model && official.providerId === settings.models.chat.providerId);

  return (
    <details className="border-line pt-3 border-t">
      <summary className="text-[12px] font-medium text-ink cursor-pointer">{tr("查看官方价与自定义单价")}</summary>
      <div className="space-y-3 mt-3">
        <Button size="sm" variant="secondary" loading={loading} onClick={() => void pullPrice()}>{tr("获取默认模型官方单价")}</Button>
        {problem ? <p role="alert" className="text-danger text-[12px]">{problem}</p> : null}
        {official && matched ? (
          <div className="rounded-md border border-line p-3 text-[12px] space-y-2">
            <p>{tr("{model} · 元 / 百万 tokens", { model: official.model })}</p>
            <p className="text-ink-3 text-[11px]">
              {tr("获取时间：{time}", { time: new Date(official.fetchedAt).toLocaleString() })} ·{" "}
              <a href={official.source} target="_blank" rel="noreferrer" className="underline text-accent">{tr("官方来源与时段规则")}</a>
            </p>
            {official.rates.map((rate) => (
              <div key={rate.period} className="flex-wrap items-center justify-between gap-2 border-t border-line pt-2 flex">
                <span>{tr("{period}：输入 {input} · 缓存命中 {cached} · 输出 {output}", { period: tr(rate.period), input: rate.inputPerMillion, cached: rate.cachedInputPerMillion, output: rate.outputPerMillion })}</span>
                <Button size="sm" onClick={() => useRate(rate)}>{tr("采用此单价")}</Button>
              </div>
            ))}
            <p className="text-ink-3 text-[11px]">{tr("当前费用估算共用一组单价。选择后用于后续显示估算，不是逐次实际账单；缓存、峰谷时段和切换模型都会影响准确度。第三方中转价不适用。")}</p>
          </div>
        ) : null}
        <div className="gap-3 @min-[420px]/context:grid-cols-2 grid">
          <Input
            label={tr("普通输入单价（缓存未命中）")} type="number" min={0} step="0.01" placeholder="0" hint={tr("元 / 百万 tokens")}
            value={pricing.inputPerMillion ? String(pricing.inputPerMillion) : ""}
            onChange={(event) => { const n = onNumber(event.target.value, true); if (n !== null) update({ aiPricing: { ...pricing, inputPerMillion: n } }); }}
          />
          <Input
            label={tr("缓存命中输入单价")} type="number" min={0} step="0.001" placeholder={tr("未配置")} hint={tr("元 / 百万 tokens；留空为未知，填 0 表示免费")}
            value={pricing.cachedInputPerMillion == null ? "" : String(pricing.cachedInputPerMillion)}
            onChange={(event) => {
              const raw = event.target.value.trim();
              const amount = raw === "" ? null : Number(raw);
              if (amount === null || (Number.isFinite(amount) && amount >= 0)) update({ aiPricing: { ...pricing, cachedInputPerMillion: amount } });
            }}
          />
          <Input
            label={tr("输出单价")} type="number" min={0} step="0.01" placeholder="0" hint={tr("元 / 百万 tokens")}
            value={pricing.outputPerMillion ? String(pricing.outputPerMillion) : ""}
            onChange={(event) => { const n = onNumber(event.target.value, true); if (n !== null) update({ aiPricing: { ...pricing, outputPerMillion: n } }); }}
          />
        </div>
      </div>
    </details>
  );
}

export function ContextSection({ settings, update }: ContextSectionProps) {
  const tr = useT();
  const toastApi = useToast();
  const statsApi = useApi<DashboardStats>("/api/stats");
  if (!settings) return null;
  const ctx = settings.defaultContext;
  const stats = statsApi.data;
  const modelKey = canonicalPricingModel(settings.models.chat.model);
  const slot = pricePeriodLabel(currentPricePeriod());

  const assign = (part: Partial<ContextConfig>) => update({ defaultContext: { ...ctx, ...part } });

  const resetContext = () => {
    update({ defaultContext: DEFAULT_CONTEXT_CONFIG });
    toastApi.toast({ title: tr("已恢复默认上下文配置"), description: tr("改动会自动保存。"), tone: "success" });
  };

  const summaryValue = ctx.includeChapterSummaries && ctx.includeChapterSummaries > 0 ? ctx.includeChapterSummaries : 0;

  return (
    <div className="space-y-4 @container/context">
      <div className="flex-wrap items-start justify-between gap-3 flex">
        <div className="min-w-0">
          <h2 className="text-lg text-ink font-serif">{tr("AI 与上下文")}</h2>
          <p className="max-w-[62ch] text-[12px] leading-6 text-ink-3 mt-1">{tr("设置 AI 默认可读取的资料和每次调用的上限。")}</p>
        </div>
        <Button variant="secondary" size="sm" className="shrink-0" icon={<RotateCcw className="size-3.5" />} onClick={resetContext}>{tr("恢复默认")}</Button>
      </div>

      <Sheet className="space-y-4">
        <BudgetPicker value={ctx.contextBudget} onSave={(contextBudget) => assign({ contextBudget })} />
        <Slider
          label={tr("单次输出上限")} min={0} max={MAX_OUTPUT_TOKENS} step={250} value={ctx.maxTokens}
          hint={ctx.maxTokens === 0 ? tr("自动") : `${ctx.maxTokens.toLocaleString()} tokens`} onChange={(maxTokens) => assign({ maxTokens })}
        />
      </Sheet>

      <Sheet>
        <h3 className="items-center gap-1.5 text-[13px] font-medium text-ink flex"><SlidersHorizontal className="text-ink-3 size-3.5" aria-hidden />{tr("上下文组成")}</h3>
        <div className="grid gap-x-6 gap-y-3 @min-[420px]/context:grid-cols-2 mt-3">
          {INCLUDE_ROWS.map((row) => (
            <Switch key={row.key} checked={ctx[row.key]} label={tr(row.name)} hint={tr(row.desc)} onChange={(next) => assign({ [row.key]: next } as Partial<ContextConfig>)} />
          ))}
        </div>
      </Sheet>

      <Sheet>
        <details>
          <summary className="text-[13px] font-medium text-ink cursor-pointer">{tr("前情、档案与角色卡细节")}</summary>
          <div className="space-y-4 mt-4">
            <Slider
              label={tr("前情摘要章数")} min={0} max={10} step={1} value={summaryValue}
              hint={ctx.includeChapterSummaries === 0 ? tr("不包含") : tr("最近 {count} 章", { count: ctx.includeChapterSummaries })}
              onChange={(includeChapterSummaries) => assign({ includeChapterSummaries })}
            />
            <div className="gap-3 @min-[420px]/context:grid-cols-2 grid">
              <div>
                <p className="text-[11.5px] text-ink-3 mb-1.5">{tr("前情摘要形式")}</p>
                <Segmented
                  value={ctx.chapterSummaryMode} options={[{ value: "summary", label: tr("摘要") }, { value: "tail", label: tr("章末片段") }]}
                  onChange={(raw) => assign({ chapterSummaryMode: raw === "tail" ? "tail" : "summary" })}
                />
              </div>
              <div>
                <p className="text-[11.5px] text-ink-3 mb-1.5">{tr("角色卡详细度")}</p>
                <Segmented
                  value={ctx.characterDetail} options={[{ value: "brief", label: tr("精简") }, { value: "standard", label: tr("标准") }, { value: "full", label: tr("完整") }]}
                  onChange={(raw) => assign({ characterDetail: raw === "brief" || raw === "full" ? raw : "standard" })}
                />
              </div>
            </div>
            <Slider label={tr("档案回溯深度")} min={1} max={6} step={1} value={ctx.archiveDepth} hint={tr("最近 {count} 章的档案", { count: ctx.archiveDepth })} onChange={(archiveDepth) => assign({ archiveDepth })} />
          </div>
        </details>
      </Sheet>

      <Sheet className="space-y-3">
        <div>
          <h3 className="font-medium text-ink text-[14px]">{tr("用量与费用")}</h3>
          <p className="text-[12px] leading-relaxed text-ink-3 mt-1">{tr("费用按接口用量估算，实际账单以服务商为准。")}</p>
          {modelKey ? <p className="text-[11px] leading-relaxed text-ink-3 mt-1">{tr("{model} 内置参考价 · 当前{period}", { model: modelKey, period: tr(slot) })}</p> : null}
        </div>
        {stats ? <SpendBlock stats={stats} pricing={settings.aiPricing} tr={tr} /> : <p className="text-ink-3 text-[12px]">{statsApi.loading ? tr("正在统计用量…") : tr("还没有用量记录。")}</p>}
        <RateEditor settings={settings} update={update} tr={tr} toast={toastApi.toast} />
      </Sheet>

      <Sheet>
        <Textarea
          label={tr("自定义指令（追加到每次请求末尾）")} rows={3} maxLength={600} value={ctx.customInstruction}
          onChange={(event) => assign({ customInstruction: event.target.value })}
          placeholder={tr("例如：保持冷峻克制的语气，不要使用现代网络用语，避免解释性旁白。")}
          hint={tr("{count}/{limit} 字 · 留空则不加", { count: ctx.customInstruction.length, limit: 600 })}
        />
      </Sheet>
      <RagSection settings={settings} update={update} />
      <StyleAssetsSection settings={settings} update={update} />
      <MemeSettingsCard settings={settings} update={update} />
    </div>
  );
}
