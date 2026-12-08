"use client";

/**
 * 梗库新建 / 编辑弹窗：四节折叠布局。
 * 1) 基础词条与定义（默认展开） 2) 四维坐标 3) 土著梗发酵与阵营边界 4) 三道筛子自检。
 * 全部收敛在弹窗内，不增加标题栏按钮密度、不占用右侧写作助手抽屉。
 */
import * as React from "react";
import { Button, Dialog, Input, Select, Switch, useToast } from "@/components/ui/kit";
import { apiGet, apiPatch, apiPost } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";
import type {
  Meme,
  MemeAdaptation,
  MemeAudienceLayer,
  MemeCarrierForm,
  MemeIntensity,
  MemeLiteralTransparency,
  MemeOriginEngine,
  MemeTaxonomySource,
  MemeTriggerMechanism,
  MemeVitalityTier,
} from "@/lib/types";
import {
  MEME_AUDIENCE_LAYERS,
  MEME_CARRIER_FORMS,
  MEME_LITERAL_TRANSPARENCIES,
  MEME_ORIGIN_ENGINES,
  MEME_TAXONOMY_SOURCES,
  MEME_TRIGGER_MECHANISMS,
  MEME_VITALITY_TIERS,
  normalizeMemeTaxonomy,
} from "@/lib/memes/taxonomy";
import { evaluateMemeGuardrails } from "@/lib/memes/guardrails";
import { MEME_FERMENTATION_STAGES } from "@/lib/memes/fermentation";
import type { MemeTranslateAlternative, MemeTranslateResult } from "@/lib/memes/translate";
import { MemeGuardrailList, stageLabel, type MemeOccurrenceView } from "./MemeTaxonomyView";

const INTENSITIES: MemeIntensity[] = ["light", "medium", "heavy"];
const ADAPTATIONS: MemeAdaptation[] = ["auto", "direct", "adapted"];

function splitList(value: string): string[] {
  return value.split(/[，,、\n]/).map((item) => item.trim()).filter(Boolean);
}

export function MemeEditorDialog({
  open,
  onClose,
  novelId,
  chapterId,
  meme,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  novelId: string;
  chapterId?: string | null;
  meme: Meme | null;
  onSaved: () => void;
}) {
  const tr = useT();
  const { toast } = useToast();
  const [current, setCurrent] = React.useState<Meme | null>(meme);
  const [phrase, setPhrase] = React.useState("");
  const [category, setCategory] = React.useState("");
  const [tagsText, setTagsText] = React.useState("");
  const [tone, setTone] = React.useState("");
  const [source, setSource] = React.useState("");
  const [intensity, setIntensity] = React.useState<MemeIntensity>("medium");
  const [adaptation, setAdaptation] = React.useState<MemeAdaptation>("auto");
  const [cooldown, setCooldown] = React.useState("14");
  const [sourceKind, setSourceKind] = React.useState<MemeTaxonomySource>("meme");
  const [vitalityTier, setVitalityTier] = React.useState<MemeVitalityTier | "">("");
  const [carrierForm, setCarrierForm] = React.useState<MemeCarrierForm>("construction");
  const [audienceLayer, setAudienceLayer] = React.useState<MemeAudienceLayer | "">("");
  const [mechanisms, setMechanisms] = React.useState<MemeTriggerMechanism[]>([]);
  const [originEngine, setOriginEngine] = React.useState<MemeOriginEngine | "">("");
  const [literalTransparency, setLiteralTransparency] = React.useState<MemeLiteralTransparency>("medium");
  const [shellSwapReady, setShellSwapReady] = React.useState(false);
  const [allowedText, setAllowedText] = React.useState("");
  const [forbiddenText, setForbiddenText] = React.useState("");
  const [propagationPath, setPropagationPath] = React.useState("");
  const [occurrences, setOccurrences] = React.useState<MemeOccurrenceView[]>([]);
  const [sceneSummary, setSceneSummary] = React.useState("");
  const [charactersText, setCharactersText] = React.useState("");
  const [anchorDetail, setAnchorDetail] = React.useState("");
  const [openSections, setOpenSections] = React.useState({ basic: true, translate: false, taxonomy: false, fermentation: false, guardrails: false });
  const [targetEra, setTargetEra] = React.useState("");
  const [factionRegister, setFactionRegister] = React.useState("");
  const [translateBusy, setTranslateBusy] = React.useState(false);
  const [translateResult, setTranslateResult] = React.useState<MemeTranslateResult | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    const tax = normalizeMemeTaxonomy(meme ?? undefined);
    setCurrent(meme);
    setPhrase(meme?.phrase ?? "");
    setCategory(meme?.category ?? "");
    setTagsText((meme?.tags ?? []).join("，"));
    setTone(meme?.tone ?? "");
    setSource(meme?.source ?? "");
    setIntensity(meme?.intensity ?? "medium");
    setAdaptation(meme?.adaptation ?? "auto");
    setCooldown(String(meme?.cooldownDays ?? 14));
    setSourceKind(tax.sourceKind);
    setVitalityTier(tax.vitalityTier ?? "");
    setCarrierForm(tax.carrierForm);
    setAudienceLayer(tax.audienceLayer ?? "");
    setMechanisms(tax.triggerMechanisms);
    setOriginEngine(tax.originEngine ?? "");
    setLiteralTransparency(tax.literalTransparency);
    setShellSwapReady(tax.shellSwapReady);
    setAllowedText(tax.allowedFactions.join("，"));
    setForbiddenText(tax.forbiddenFactions.join("，"));
    setPropagationPath(tax.propagationPath);
    setOpenSections({ basic: true, translate: false, taxonomy: false, fermentation: false, guardrails: false });
    setTranslateResult(null);
  }, [open, meme]);

  const loadOccurrences = React.useCallback(async (memeId: string) => {
    try {
      const list = await apiGet<MemeOccurrenceView[]>(`/api/memes/${memeId}/occurrences?novelId=${encodeURIComponent(novelId)}`);
      setOccurrences(Array.isArray(list) ? list : []);
    } catch {
      setOccurrences([]);
    }
  }, [novelId]);

  React.useEffect(() => {
    if (!open || !meme?.id) {
      setOccurrences([]);
      return;
    }
    void loadOccurrences(meme.id);
  }, [open, meme?.id, loadOccurrences]);

  const warnings = React.useMemo(
    () => evaluateMemeGuardrails({
      meme: {
        id: current?.id ?? "draft",
        sourceKind,
        vitalityTier: vitalityTier || null,
        audienceLayer: audienceLayer || null,
        literalTransparency,
        shellSwapReady,
      },
      occurrences: occurrences.map((item) => ({ chapterNum: item.chapterNum, fermentationStage: item.fermentationStage ?? null })),
      seriousRegister: false,
    }),
    [current?.id, sourceKind, vitalityTier, audienceLayer, literalTransparency, shellSwapReady, occurrences],
  );

  const save = async () => {
    if (!phrase.trim()) {
      toast({ title: tr("热梗短语不能为空"), tone: "error" });
      return;
    }
    setBusy(true);
    try {
      const body = {
        phrase: phrase.trim(),
        category: category.trim() || undefined,
        tags: splitList(tagsText),
        tone: tone.trim(),
        source: source.trim(),
        intensity,
        adaptation,
        cooldownDays: Number(cooldown) || 0,
        sourceKind,
        vitalityTier: vitalityTier || null,
        triggerMechanisms: mechanisms,
        carrierForm,
        audienceLayer: audienceLayer || null,
        originEngine: originEngine || null,
        allowedFactions: splitList(allowedText),
        forbiddenFactions: splitList(forbiddenText),
        propagationPath,
        literalTransparency,
        shellSwapReady,
      };
      if (current?.id) {
        const updated = await apiPatch<Meme>(`/api/memes/${current.id}`, body);
        setCurrent(updated);
        toast({ title: tr("已保存"), tone: "success" });
      } else {
        await apiPost<Meme>("/api/memes", { ...body, novelId });
        toast({ title: tr("已新建热梗"), tone: "success" });
      }
      onSaved();
      onClose();
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : tr("保存失败"), tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const [stageHint, setStageHint] = React.useState(false);
  const setStage = async (to: string | null | undefined) => {
    if (!current?.id) return;
    setBusy(true);
    try {
      const result = await apiPost<{ meme: Meme; stepwise: boolean }>(
        `/api/memes/${current.id}/fermentation`,
        to === undefined ? {} : { to },
      );
      setCurrent(result.meme);
      setStageHint(result.stepwise === false);
      onSaved();
      toast({ title: tr("已保存发酵阶段"), tone: "success" });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : tr("无法推进发酵阶段"), tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const recordOccurrence = async () => {
    if (!current?.id) return;
    setBusy(true);
    try {
      await apiPost(`/api/memes/${current.id}/occurrences`, {
        novelId,
        chapterId: chapterId ?? null,
        fermentationStage: current.fermentationStage ?? null,
        sceneSummary,
        characters: splitList(charactersText),
        anchorDetail,
      });
      setSceneSummary("");
      setCharactersText("");
      setAnchorDetail("");
      await loadOccurrences(current.id);
      onSaved();
      toast({ title: tr("已记录本次回调"), tone: "success" });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : tr("无法记录出场"), tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const runTranslate = async () => {
    if (!phrase.trim()) {
      toast({ title: tr("请先填写待转译的词条名"), tone: "error" });
      return;
    }
    if (!targetEra.trim()) {
      toast({ title: tr("请填写目标时代"), tone: "error" });
      return;
    }
    setTranslateBusy(true);
    try {
      const result = await apiPost<MemeTranslateResult>("/api/memes/translate", {
        phrase: phrase.trim(),
        targetEra: targetEra.trim(),
        factionRegister: factionRegister.trim(),
      });
      setTranslateResult(result);
      if (result.source === "fallback") {
        toast({ title: tr("转译不可用：{reason}", { reason: result.reason || tr("未知原因") }), tone: "error" });
      }
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : tr("转译失败"), tone: "error" });
    } finally {
      setTranslateBusy(false);
    }
  };

  const applyAlternative = (alternative: MemeTranslateAlternative) => {
    setPhrase(alternative.phrase);
    if (alternative.tone) setTone(alternative.tone);
    setSourceKind("argot");
    setLiteralTransparency("high");
    setShellSwapReady(true);
    toast({ title: tr("已回填到词条表单"), tone: "success" });
  };

  const section = (key: keyof typeof openSections, title: string, body: React.ReactNode) => (
    <section className="rounded border border-line/70">
      <button
        type="button"
        aria-expanded={openSections[key]}
        onClick={() => setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }))}
        className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[12px] font-medium text-ink hover:text-accent"
      >
        <span>{title}</span>
        <span className="text-[10px] text-ink-4">{openSections[key] ? tr("收起") : tr("展开")}</span>
      </button>
      {openSections[key] ? <div className="space-y-2 border-t border-line/60 px-2.5 py-2">{body}</div> : null}
    </section>
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={current?.id ? tr("编辑热梗") : tr("新建热梗")}
      width={620}
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={onClose} disabled={busy}>{tr("取消")}</Button>
          <Button size="sm" variant="primary" onClick={() => void save()} loading={busy}>{tr("保存")}</Button>
        </>
      }
    >
      <div className="space-y-2">
        {section("basic", tr("基础词条与定义"), (
          <>
            <Input value={phrase} onChange={(event) => setPhrase(event.target.value)} placeholder={tr("词条名")} className="h-8 text-[12px]" />
            <div className="grid gap-2 @min-[520px]/dialog:grid-cols-2">
              <Input value={category} onChange={(event) => setCategory(event.target.value)} placeholder={tr("分类")} className="h-8 text-[12px]" />
              <Input value={tagsText} onChange={(event) => setTagsText(event.target.value)} placeholder={tr("标签（逗号分隔）")} className="h-8 text-[12px]" />
            </div>
            <div className="grid gap-2 @min-[520px]/dialog:grid-cols-2">
              <Input value={tone} onChange={(event) => setTone(event.target.value)} placeholder={tr("语气")} className="h-8 text-[12px]" />
              <Input value={source} onChange={(event) => setSource(event.target.value)} placeholder={tr("来源（纯文本）")} className="h-8 text-[12px]" />
            </div>
            <div className="grid gap-2 @min-[520px]/dialog:grid-cols-3">
              <Select
                className="h-8 text-[12px]"
                aria-label={tr("注入浓度")}
                value={intensity}
                onChange={(event) => setIntensity(event.target.value as MemeIntensity)}
                options={INTENSITIES.map((value) => ({ value, label: value }))}
              />
              <Select
                className="h-8 text-[12px]"
                aria-label={tr("适配方式")}
                value={adaptation}
                onChange={(event) => setAdaptation(event.target.value as MemeAdaptation)}
                options={ADAPTATIONS.map((value) => ({ value, label: value }))}
              />
              <Input value={cooldown} onChange={(event) => setCooldown(event.target.value)} placeholder={tr("冷却天数")} className="h-8 text-[12px]" />
            </div>
          </>
        ))}

        {section("translate", tr("拆壳留核转译"), (
          <>
            <p className="text-[10.5px] text-ink-4">{tr("把现代热梗或句式剥离词皮，只保留反差内核，再换成符合时代与阵营语域的土著表达。")}</p>
            <div className="grid gap-2 @min-[520px]/dialog:grid-cols-2">
              <Input value={targetEra} onChange={(event) => setTargetEra(event.target.value)} placeholder={tr("目标时代（如 明中期漕运）")} className="h-8 text-[12px]" />
              <Input value={factionRegister} onChange={(event) => setFactionRegister(event.target.value)} placeholder={tr("阵营语域（如 码头苦力、市井商贾）")} className="h-8 text-[12px]" />
            </div>
            <Button size="sm" variant="secondary" disabled={translateBusy} loading={translateBusy} onClick={() => void runTranslate()}>
              {tr("生成转译方案")}
            </Button>
            {translateResult?.source === "model" ? (
              <div className="space-y-2">
                <div className="rounded border border-line/60 px-2 py-1.5">
                  <p className="text-[10.5px] text-ink-4">{tr("反差内核")}</p>
                  <p className="text-[11.5px] text-ink-2">{translateResult.core}</p>
                </div>
                <div className="space-y-1">
                  <p className="text-[10.5px] text-ink-4">{tr("土著替代方案")}</p>
                  {translateResult.alternatives.map((alternative, index) => (
                    <div key={`${alternative.phrase}-${index}`} className="flex items-start justify-between gap-2 rounded border border-line/60 px-2 py-1.5">
                      <div className="min-w-0">
                        <p className="text-[11.5px] text-ink-2">
                          {alternative.phrase}
                          {alternative.tone ? <span className="ml-1 text-ink-4">· {alternative.tone}</span> : null}
                        </p>
                        {alternative.note ? <p className="text-[10.5px] text-ink-4">{alternative.note}</p> : null}
                      </div>
                      <Button size="sm" variant="ghost" onClick={() => applyAlternative(alternative)}>{tr("回填到词条")}</Button>
                    </div>
                  ))}
                </div>
                <div className="rounded border border-line/60 px-2 py-1.5">
                  <p className="text-[10.5px] text-ink-4">{tr("首次埋设思路（动作先行、零旁白下定义）")}</p>
                  <p className="text-[11.5px] text-ink-2">{translateResult.firstSeed}</p>
                </div>
              </div>
            ) : null}
            {translateResult?.source === "fallback" ? (
              <p className="text-[10.5px] text-gold">{tr("转译不可用：{reason}", { reason: translateResult.reason || tr("未知原因") })}</p>
            ) : null}
          </>
        ))}

        {section("taxonomy", tr("四维坐标"), (
          <>
            <div className="grid gap-2 @min-[520px]/dialog:grid-cols-2">
              <Select
                className="h-8 text-[12px]"
                aria-label={tr("来源类型")}
                value={sourceKind}
                onChange={(event) => setSourceKind(event.target.value as MemeTaxonomySource)}
                options={MEME_TAXONOMY_SOURCES.map((value) => ({ value, label: value }))}
              />
              <Select
                className="h-8 text-[12px]"
                aria-label={tr("生命力分级")}
                value={vitalityTier}
                onChange={(event) => setVitalityTier(event.target.value as MemeVitalityTier | "")}
                options={[{ value: "", label: tr("未分级") }, ...MEME_VITALITY_TIERS.map((value) => ({ value, label: value }))]}
              />
              <Select
                className="h-8 text-[12px]"
                aria-label={tr("承载形态")}
                value={carrierForm}
                onChange={(event) => setCarrierForm(event.target.value as MemeCarrierForm)}
                options={MEME_CARRIER_FORMS.map((value) => ({ value, label: value }))}
              />
              <Select
                className="h-8 text-[12px]"
                aria-label={tr("传播门槛")}
                value={audienceLayer}
                onChange={(event) => setAudienceLayer(event.target.value as MemeAudienceLayer | "")}
                options={[{ value: "", label: tr("未分级") }, ...MEME_AUDIENCE_LAYERS.map((value) => ({ value, label: value }))]}
              />
            </div>
            <div className="flex flex-wrap gap-1">
              {MEME_TRIGGER_MECHANISMS.map((mechanism) => {
                const active = mechanisms.includes(mechanism);
                return (
                  <button
                    key={mechanism}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setMechanisms((prev) => (active ? prev.filter((item) => item !== mechanism) : [...prev, mechanism]))}
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-[10.5px] transition-colors",
                      active ? "border-accent/40 bg-accent/10 text-accent" : "border-line text-ink-3 hover:text-ink",
                    )}
                  >
                    {mechanism}
                  </button>
                );
              })}
            </div>
            <div className="grid gap-2 @min-[520px]/dialog:grid-cols-2">
              <Select
                className="h-8 text-[12px]"
                aria-label={tr("衍生引擎")}
                value={originEngine}
                onChange={(event) => setOriginEngine(event.target.value as MemeOriginEngine | "")}
                options={[{ value: "", label: tr("未标注") }, ...MEME_ORIGIN_ENGINES.map((value) => ({ value, label: value }))]}
              />
              <Select
                className="h-8 text-[12px]"
                aria-label={tr("字面透明度")}
                value={literalTransparency}
                onChange={(event) => setLiteralTransparency(event.target.value as MemeLiteralTransparency)}
                options={MEME_LITERAL_TRANSPARENCIES.map((value) => ({ value, label: value }))}
              />
            </div>
            <label className="flex items-center gap-2 text-[11.5px] text-ink-2">
              <Switch checked={shellSwapReady} onChange={setShellSwapReady} />
              {tr("已拆壳留核（剥离现代词皮）")}
            </label>
          </>
        ))}

        {section("fermentation", tr("土著梗发酵与阵营边界"), (
          <>
            <Input value={allowedText} onChange={(event) => setAllowedText(event.target.value)} placeholder={tr("允许使用的阵营（逗号分隔）")} className="h-8 text-[12px]" />
            <Input value={forbiddenText} onChange={(event) => setForbiddenText(event.target.value)} placeholder={tr("不该知晓的阵营（逗号分隔）")} className="h-8 text-[12px]" />
            <Input value={propagationPath} onChange={(event) => setPropagationPath(event.target.value)} placeholder={tr("传播路径（如 码头苦力 → 商船驿卒 → 茶馆说书）")} className="h-8 text-[12px]" />
            <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-ink-2">
              <span>{tr("当前阶段：{stage}", { stage: tr(stageLabel(current?.fermentationStage)) })}</span>
              <Select
                className="h-7 text-[11.5px]"
                aria-label={tr("手动指定阶段")}
                value={current?.fermentationStage ?? ""}
                onChange={(event) => void setStage(event.target.value ? event.target.value : null)}
                options={[
                  { value: "", label: tr("入库待埋") },
                  ...MEME_FERMENTATION_STAGES.map((value) => ({ value, label: tr(stageLabel(value)) })),
                ]}
              />
              <Button size="sm" variant="secondary" disabled={!current?.id || busy} onClick={() => void setStage(undefined)}>
                {tr("推进到下一阶段")}
              </Button>
            </div>
            {stageHint ? (
              <p className="text-[10.5px] text-gold">{tr("当前不是逐级推进，已按你的指定保存。")}</p>
            ) : null}
            <div className="space-y-1">
              <p className="text-[11px] text-ink-4">{tr("出场记录（{count}）", { count: occurrences.length })}</p>
              {occurrences.length ? (
                <ul className="space-y-1">
                  {occurrences.map((item, index) => (
                    <li key={`${item.chapterNum}-${index}`} className="rounded border border-line/60 px-2 py-1 text-[10.5px] text-ink-2">
                      {tr("第 {num} 章", { num: item.chapterNum || "?" })} · {tr(stageLabel(item.fermentationStage))}
                      {item.sceneSummary ? <span className="ml-1 text-ink-3">{item.sceneSummary}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[10.5px] text-ink-4">{tr("尚未记录出场；记录首次正文埋设后才会进入发酵流转。")}</p>
              )}
            </div>
            <div className="space-y-1 rounded border border-line/60 p-2">
              <Input value={sceneSummary} onChange={(event) => setSceneSummary(event.target.value)} placeholder={tr("场景摘要")} className="h-7 text-[11.5px]" />
              <Input value={charactersText} onChange={(event) => setCharactersText(event.target.value)} placeholder={tr("关联角色（逗号分隔）")} className="h-7 text-[11.5px]" />
              <Input value={anchorDetail} onChange={(event) => setAnchorDetail(event.target.value)} placeholder={tr("复用的动作 / 物件锚点")} className="h-7 text-[11.5px]" />
              <Button size="sm" variant="secondary" disabled={!current?.id || busy} onClick={() => void recordOccurrence()}>
                {tr("记录本次回调")}
              </Button>
            </div>
          </>
        ))}

        {section("guardrails", tr("三道筛子自检（非阻断）"), (
          warnings.length ? (
            <MemeGuardrailList warnings={warnings} />
          ) : (
            <p className="text-[11px] text-ink-3">{tr("当前未触发防雷预警。")}</p>
          )
        ))}
      </div>
    </Dialog>
  );
}
