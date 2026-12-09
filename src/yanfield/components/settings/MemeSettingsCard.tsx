"use client";

import * as React from "react";
import { Sparkles } from "lucide-react";
import { Card, Input, Switch } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import type { AppSettings, MemeAdaptation, MemeIntensity } from "@/lib/types";

const INTENSITIES: Array<{ value: MemeIntensity; label: string }> = [
  { value: "light", label: "轻" },
  { value: "medium", label: "中" },
  { value: "heavy", label: "重" },
];
const ADAPTATIONS: Array<{ value: MemeAdaptation; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "direct", label: "原梗直用" },
  { value: "adapted", label: "题材化用" },
];

export function MemeSettingsCard({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  const tr = useT();
  const memes = settings.memes;
  const patch = (next: Partial<AppSettings["memes"]>) => update({ memes: { ...memes, ...next } });

  return (
    <Card className="p-4">
      <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
        <Sparkles className="size-3.5 text-ink-3" aria-hidden />
        {tr("梗库")}
      </h3>
      <p className="mt-1.5 text-[12px] leading-6 text-ink-2">
        {tr("默认关闭。开启后可在写作台左栏维护「本书梗库」与「通用技法库」，并把选中的梗交给 AI 自然化用；新闻与热搜抓取已永久下线，不会再向词库灌入任何外部热点。")}
      </p>
      <div className="mt-3 flex items-center justify-between gap-3 rounded-md border border-line bg-surface-2/40 px-3 py-2">
        <div className="min-w-0">
          <p className="text-[12px] font-medium text-ink">{tr("启用梗库模块")}</p>
          <p className="mt-0.5 text-[10.5px] text-ink-3">{tr("关闭时写作台入口与 AI 注入全部隐藏，已有数据保留。")}</p>
        </div>
        <Switch checked={memes.enabled} aria-label={tr("启用梗库模块")} onChange={(enabled) => patch({ enabled })} />
      </div>
      {memes.enabled ? (
        <div className="mt-3 grid gap-3 @min-[560px]/context:grid-cols-2">
          <label className="text-[11.5px] text-ink-3">
            {tr("默认注入浓度")}
            <select
              value={memes.defaultIntensity}
              onChange={(event) => patch({ defaultIntensity: event.target.value as MemeIntensity })}
              className="mt-1 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12px] text-ink focus-visible:outline-accent"
            >
              {INTENSITIES.map((item) => <option key={item.value} value={item.value}>{tr(item.label)}</option>)}
            </select>
          </label>
          <label className="text-[11.5px] text-ink-3">
            {tr("默认用梗方式")}
            <select
              value={memes.defaultAdaptation}
              onChange={(event) => patch({ defaultAdaptation: event.target.value as MemeAdaptation })}
              className="mt-1 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12px] text-ink focus-visible:outline-accent"
            >
              {ADAPTATIONS.map((item) => <option key={item.value} value={item.value}>{tr(item.label)}</option>)}
            </select>
          </label>
          <label className="text-[11.5px] text-ink-3">
            {tr("默认冷却天数")}
            <Input
              type="number"
              min={0}
              max={365}
              value={String(memes.cooldownDays)}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value)) patch({ cooldownDays: Math.max(0, Math.min(365, Math.round(value))) });
              }}
            />
          </label>
          <label className="text-[11.5px] text-ink-3">
            {tr("提示词预算（字符）")}
            <Input
              type="number"
              min={400}
              max={8000}
              value={String(memes.promptBudget)}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value)) patch({ promptBudget: Math.max(400, Math.min(8000, Math.round(value))) });
              }}
            />
          </label>
          <div className="flex items-center justify-between gap-3 rounded-md border border-line bg-surface-2/40 px-3 py-2 @min-[560px]/context:col-span-2">
            <div className="min-w-0">
              <p className="text-[12px] font-medium text-ink">{tr("未手动选梗时自动择梗")}</p>
              <p className="mt-0.5 text-[10.5px] text-ink-3">{tr("只从已订阅分类与未冷却候选中本地挑选；不会请求外部服务。")}</p>
            </div>
            <Switch checked={memes.autoSelect} aria-label={tr("自动择梗")} onChange={(autoSelect) => patch({ autoSelect })} />
          </div>
        </div>
      ) : null}
    </Card>
  );
}
