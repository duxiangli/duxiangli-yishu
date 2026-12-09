"use client";

/**
 * 梗库四维坐标的克制展示组件：徽章、四阶段微进度条、预警点、紧凑筛选与展开详情。
 * 所有新增配置与筛选都收敛在梗库主视图内，不增加标题栏按钮、不占用右侧写作助手抽屉。
 */
import * as React from "react";
import { Badge, Select } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";
import type {
  Meme,
  MemeAudienceLayer,
  MemeCarrierForm,
  MemeFermentationStage,
  MemeTaxonomySource,
  MemeTriggerMechanism,
  MemeVitalityTier,
} from "@/lib/types";
import {
  MEME_AUDIENCE_LAYERS,
  MEME_CARRIER_FORMS,
  MEME_ORIGIN_ENGINES,
  MEME_TAXONOMY_SOURCES,
  MEME_TRIGGER_MECHANISMS,
  MEME_VITALITY_TIERS,
  type MemeTaxonomyFilter,
  type MemeTaxonomyQuickFilter,
} from "@/lib/memes/taxonomy";
import { MEME_FERMENTATION_STAGES, fermentationStageIndex } from "@/lib/memes/fermentation";
import type { MemeGuardrailCode, MemeGuardrailWarning } from "@/lib/memes/guardrails";

export interface MemeOccurrenceView {
  chapterNum: number;
  fermentationStage?: MemeFermentationStage | null;
  sceneSummary?: string | null;
  characters?: string[] | null;
  anchorDetail?: string | null;
}

export function guardrailMessage(code: MemeGuardrailCode): string {
  switch (code) {
    case "low_literal_transparency":
      return "L4 土著梗字面透明度偏低：建议补充具象物理词根，或用动作后果替代旁白解释。";
    case "shell_swap_risk":
      return "出戏风险：T3/T4 现代词皮尚未拆壳，建议「拆壳留核」转译后再用。";
    case "wear_out":
      return "审美疲劳预警：发酵阶段未推进却高频复读，建议推进阶段或暂停复用。";
    case "chapter_overload":
      return "单章新词过载：同章 seeded 超过 2 个，建议每场景 1–2 个。";
  }
}

export function stageLabel(stage: MemeFermentationStage | null | undefined): string {
  if (!stage) return "入库待埋";
  if (stage === "seeded") return "已埋设";
  if (stage === "calibrated") return "已校准";
  if (stage === "inverted") return "已反用";
  return "已跨卷回收";
}

/** 卡片默认态：T/L 徽章 + 四阶段微进度条 + 预警小红点。 */
export function MemeTaxonomyBadges({ meme, warningCount }: { meme: Meme; warningCount: number }) {
  const tr = useT();
  const stageIndex = fermentationStageIndex(meme.fermentationStage);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1 text-[10px] text-ink-3">
      <Badge tone={meme.vitalityTier === "T0" || meme.vitalityTier === "T1" ? "accent" : undefined}>
        {meme.vitalityTier ?? tr("未分级")}
      </Badge>
      <Badge>{meme.audienceLayer ?? tr("未分级")}</Badge>
      <span
        className="inline-flex items-center gap-0.5"
        aria-label={tr("发酵阶段：{stage}", { stage: tr(stageLabel(meme.fermentationStage)) })}
        title={tr("发酵阶段：{stage}", { stage: tr(stageLabel(meme.fermentationStage)) })}
      >
        {MEME_FERMENTATION_STAGES.map((stage, index) => (
          <span
            key={stage}
            className={cn("h-1 w-3 rounded-full", index <= stageIndex ? "bg-accent" : "bg-line")}
          />
        ))}
      </span>
      <span className="truncate">{tr(stageLabel(meme.fermentationStage))}</span>
      {warningCount > 0 ? (
        <span
          className="size-1.5 shrink-0 rounded-full bg-danger"
          aria-label={tr("存在 {count} 条防雷预警", { count: warningCount })}
          title={tr("存在 {count} 条防雷预警", { count: warningCount })}
        />
      ) : null}
    </div>
  );
}

/** 顶部紧凑多维筛选 + 快捷芯片。 */
export function MemeTaxonomyFilterBar({
  filter,
  onChange,
}: {
  filter: MemeTaxonomyFilter;
  onChange: (next: MemeTaxonomyFilter) => void;
}) {
  const tr = useT();
  const all = { value: "", label: tr("全部") };
  const quickChips: { key: MemeTaxonomyQuickFilter; label: string }[] = [
    { key: "calibrate", label: tr("待校准") },
    { key: "recall", label: tr("待回收") },
    { key: "warning", label: tr("有预警") },
    { key: "unplaced", label: tr("入库待埋") },
  ];
  return (
    <div className="mb-1.5 space-y-1 rounded-lg border border-line/70 bg-surface-2/40 px-2 py-1.5">
      <div className="grid gap-1 @min-[520px]/meme:grid-cols-3">
        <Select
          className="h-7 text-[11px]"
          aria-label={tr("来源类型")}
          value={filter.sourceKind ?? ""}
          onChange={(event) => onChange({ ...filter, sourceKind: (event.target.value || null) as MemeTaxonomySource | null })}
          options={[all, ...MEME_TAXONOMY_SOURCES.map((value) => ({ value, label: value }))]}
        />
        <Select
          className="h-7 text-[11px]"
          aria-label={tr("生命力分级")}
          value={filter.vitalityTier ?? ""}
          onChange={(event) => onChange({ ...filter, vitalityTier: (event.target.value || null) as MemeVitalityTier | "ungraded" | null })}
          options={[all, { value: "ungraded", label: tr("未分级") }, ...MEME_VITALITY_TIERS.map((value) => ({ value, label: value }))]}
        />
        <Select
          className="h-7 text-[11px]"
          aria-label={tr("触发机制")}
          value={filter.triggerMechanism ?? ""}
          onChange={(event) => onChange({ ...filter, triggerMechanism: (event.target.value || null) as MemeTriggerMechanism | null })}
          options={[all, ...MEME_TRIGGER_MECHANISMS.map((value) => ({ value, label: value }))]}
        />
        <Select
          className="h-7 text-[11px]"
          aria-label={tr("承载形态")}
          value={filter.carrierForm ?? ""}
          onChange={(event) => onChange({ ...filter, carrierForm: (event.target.value || null) as MemeCarrierForm | null })}
          options={[all, ...MEME_CARRIER_FORMS.map((value) => ({ value, label: value }))]}
        />
        <Select
          className="h-7 text-[11px]"
          aria-label={tr("传播门槛")}
          value={filter.audienceLayer ?? ""}
          onChange={(event) => onChange({ ...filter, audienceLayer: (event.target.value || null) as MemeAudienceLayer | "ungraded" | null })}
          options={[all, { value: "ungraded", label: tr("未分级") }, ...MEME_AUDIENCE_LAYERS.map((value) => ({ value, label: value }))]}
        />
        <Select
          className="h-7 text-[11px]"
          aria-label={tr("发酵阶段")}
          value={filter.fermentationStage ?? ""}
          onChange={(event) =>
            onChange({ ...filter, fermentationStage: (event.target.value || null) as MemeFermentationStage | "unplaced" | null })
          }
          options={[
            all,
            { value: "unplaced", label: tr("入库待埋") },
            ...MEME_FERMENTATION_STAGES.map((value) => ({ value, label: tr(stageLabel(value)) })),
          ]}
        />
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {quickChips.map((chip) => {
          const active = filter.quick === chip.key;
          return (
            <button
              key={chip.key}
              type="button"
              aria-pressed={active}
              onClick={() => onChange({ ...filter, quick: active ? null : chip.key })}
              className={cn(
                "rounded-full border px-2 py-0.5 text-[10px] transition-colors",
                active ? "border-accent/40 bg-accent/10 text-accent" : "border-line text-ink-3 hover:text-ink",
              )}
            >
              {chip.label}
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => onChange({})}
          className="ml-auto text-[10px] text-ink-4 hover:text-ink"
        >
          {tr("重置筛选")}
        </button>
      </div>
    </div>
  );
}

export function MemeGuardrailList({ warnings }: { warnings: readonly MemeGuardrailWarning[] }) {
  const tr = useT();
  if (!warnings.length) return null;
  return (
    <ul className="space-y-1">
      {warnings.map((warning, index) => (
        <li key={`${warning.code}-${index}`} className="rounded border border-danger/25 bg-danger/5 px-2 py-1 text-[10.5px] leading-relaxed text-danger">
          {tr(guardrailMessage(warning.code))}
        </li>
      ))}
    </ul>
  );
}

/** 展开态：完整四维坐标、阵营边界、传播路径与跨章出场时间轴。 */
export function MemeTaxonomyDetail({
  meme,
  occurrences,
  warnings,
}: {
  meme: Meme;
  occurrences: readonly MemeOccurrenceView[];
  warnings: readonly MemeGuardrailWarning[];
}) {
  const tr = useT();
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex min-w-0 gap-2 text-[10.5px] leading-relaxed">
      <span className="shrink-0 text-ink-4">{label}</span>
      {/* 传播路径可能带换行（内置技法种子的「传播路径」+「写法要领」同列），必须保留换行可读 */}
      <span className="min-w-0 whitespace-pre-line break-words text-ink-2">{value}</span>
    </div>
  );
  return (
    <div className="space-y-1.5 rounded border border-line/70 bg-surface-2/40 px-2 py-1.5">
      {row(tr("来源类型"), meme.sourceKind ?? "meme")}
      {row(tr("生命力 / 传播门槛"), `${meme.vitalityTier ?? tr("未分级")} · ${meme.audienceLayer ?? tr("未分级")}`)}
      {row(tr("承载形态"), meme.carrierForm ?? "construction")}
      {row(tr("触发机制"), (meme.triggerMechanisms ?? []).length ? (meme.triggerMechanisms ?? []).join("、") : tr("未标注"))}
      {row(tr("衍生引擎"), meme.originEngine ?? tr("未标注"))}
      {row(tr("允许使用的阵营"), (meme.allowedFactions ?? []).length ? (meme.allowedFactions ?? []).join("、") : tr("未标注"))}
      {row(tr("不该知晓的阵营"), (meme.forbiddenFactions ?? []).length ? (meme.forbiddenFactions ?? []).join("、") : tr("未标注"))}
      {row(tr("传播路径"), meme.propagationPath || tr("未标注"))}
      {row(tr("字面透明度 / 是否已拆壳"), `${meme.literalTransparency ?? "medium"} · ${meme.shellSwapReady ? tr("已拆壳") : tr("未拆壳")}`)}
      <MemeGuardrailList warnings={warnings} />
      <div className="space-y-1 pt-1">
        <p className="text-[10.5px] text-ink-4">{tr("出场轨迹（累计 {count} 次）", { count: occurrences.length })}</p>
        {occurrences.length ? (
          <ol className="space-y-1">
            {occurrences.map((item, index) => (
              <li key={`${item.chapterNum}-${index}`} className="rounded border border-line/60 bg-surface px-2 py-1 text-[10.5px] text-ink-2">
                <span className="text-ink-4">{tr("第 {num} 章", { num: item.chapterNum || "?" })}</span>
                <span className="mx-1 text-ink-4">·</span>
                <span>{tr(stageLabel(item.fermentationStage))}</span>
                {item.sceneSummary ? <p className="mt-0.5 break-words text-ink-3">{item.sceneSummary}</p> : null}
                {item.characters?.length ? <p className="text-ink-3">{tr("角色：{names}", { names: item.characters.join("、") })}</p> : null}
                {item.anchorDetail ? <p className="text-ink-3">{tr("锚点：{detail}", { detail: item.anchorDetail })}</p> : null}
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-[10.5px] text-ink-4">{tr("尚未记录出场；记录首次正文埋设后才会进入发酵流转。")}</p>
        )}
      </div>
    </div>
  );
}

export { MEME_ORIGIN_ENGINES };
