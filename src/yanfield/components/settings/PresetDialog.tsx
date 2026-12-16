"use client";

import * as React from "react";
import { Save } from "lucide-react";
import { Button, Dialog, Input, Select, Slider, Switch, Textarea } from "@/components/ui/kit";
import { apiPatch, apiPost, notifyDataChanged } from "@/lib/client/api";
import { getYanfieldLocale, translateFor, useT } from "@/lib/i18n";
import { PRESET_EN } from "@/lib/ai/preset-en";
import { AI_FEATURE_LABEL, type AiFeature, type PromptPreset } from "@/lib/types";

export interface PresetDialogProps {
  open: boolean; preset: PromptPreset | null; onClose: () => void; onSaved: (preset: PromptPreset) => void;
}

interface Draft {
  temperature: number; feature: AiFeature; modelRole: "chat" | "prose"; name: string;
  enabled: boolean; systemPrompt: string; userTemplate: string;
}

type PromptKey = "systemPrompt" | "userTemplate";

const SAVE_GLYPH = <Save className="size-4" />;
const EMPTY_DRAFT: Draft = { temperature: 0.8, feature: "chat", modelRole: "chat", name: "", enabled: true, systemPrompt: "", userTemplate: "" };
const ROLE_PAIRS: Array<[Draft["modelRole"], string]> = [
  ["chat", "通用任务（默认）"],
  ["prose", "长文任务（可选）"],
];
const PROMPT_SLOTS: Array<{ key: PromptKey; rows: number; sample: string; note: string }> = [
  { key: "systemPrompt", rows: 5, sample: "定义角色、语气、禁止事项……", note: "支持占位符：{{novelTitle}} {{genre}} {{context}} {{chapter}} {{selection}} {{words}} 等。" },
  { key: "userTemplate", rows: 5, sample: "把任务与素材拼成一次请求……", note: "留空则走该场景的默认模板。" },
];

function englishPromptPair(seed: PromptPreset): Partial<Record<PromptKey, string>> {
  if (getYanfieldLocale() !== "en") return {};
  const entry = PRESET_EN[seed.name];
  return entry ? { systemPrompt: entry.systemPrompt, userTemplate: entry.userTemplate } : {};
}

function draftOf(seed: PromptPreset | null): Draft {
  if (!seed) return EMPTY_DRAFT;
  const translated = englishPromptPair(seed);
  const locale = getYanfieldLocale();
  return {
    temperature: seed.temperature,
    feature: seed.feature,
    modelRole: seed.modelRole,
    name: seed.isBuiltin ? translateFor(locale, seed.name) : seed.name,
    enabled: seed.enabled,
    systemPrompt: translated.systemPrompt ?? seed.systemPrompt,
    userTemplate: translated.userTemplate ?? seed.userTemplate,
  };
}

function checkDraft(sheet: Draft): { problem: "name" | "content" } | { name: string } {
  const cleanName = sheet.name.trim();
  if (!cleanName) return { problem: "name" };
  if (!sheet.systemPrompt.trim() && !sheet.userTemplate.trim()) return { problem: "content" };
  return { name: cleanName };
}

export function PresetDialog({ open, preset: seed, onClose, onSaved }: PresetDialogProps) {
  const tr = useT();
  const [sheet, setDraft] = React.useState<Draft>(EMPTY_DRAFT);
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const readOnly = Boolean(seed?.isBuiltin);

  React.useEffect(() => {
    if (!open) return;
    setDraft(draftOf(seed));
    setNotice(null);
    setBusy(false);
  }, [open, seed]);

  const assign = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((old) => ({ ...old, [key]: value }));
  const onText = (key: "name" | PromptKey) =>
    (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => assign(key, event.target.value);

  const commitPreset = async () => {
    const checked = checkDraft(sheet);
    if ("problem" in checked) {
      setNotice(tr(checked.problem === "name" ? "给预设起个名字吧，例如「更克制的润色」。" : "至少填写系统提示词或用户模板之一。"));
      return;
    }
    setBusy(true);
    setNotice(null);
    const body = {
      name: checked.name, feature: sheet.feature, temperature: sheet.temperature, modelRole: sheet.modelRole,
      systemPrompt: sheet.systemPrompt.trim(), userTemplate: sheet.userTemplate.trim(), enabled: sheet.enabled,
      novelId: seed?.novelId ?? null,
    };
    try {
      const created = seed ? await apiPatch<PromptPreset>(`/api/presets/${seed.id}`, body) : await apiPost<PromptPreset>("/api/presets", body);
      notifyDataChanged("presets");
      onSaved(created);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : tr("保存失败，请稍后再试。"));
    } finally {
      setBusy(false);
    }
  };

  const sceneOptions = (Object.keys(AI_FEATURE_LABEL) as AiFeature[]).map((feature) => ({ value: feature, label: tr(AI_FEATURE_LABEL[feature]) }));
  const dialogTitle = readOnly ? tr("内置提示词（只读）") : tr(seed ? "编辑提示词预设" : "新建提示词预设");

  return (
    <Dialog open={open} width={680} onClose={onClose} description={tr("提示词是白盒的：你可以看到、改掉、恢复默认，AI 的行为由你决定。")} title={dialogTitle}
      footer={
        <>
          <Button disabled={busy} variant="ghost" onClick={onClose}>{tr("关闭")}</Button>
          {readOnly ? null : (
            <Button loading={busy} variant="primary" icon={SAVE_GLYPH} onClick={() => void commitPreset()}>{tr("保存预设")}</Button>
          )}
        </>
      }>
      <form className="space-y-3.5" onSubmit={(event) => { event.preventDefault(); void commitPreset(); }}>
        <div className="grid gap-3.5 @min-[540px]/dialog:grid-cols-2">
          <Input error={notice} autoFocus disabled={readOnly} maxLength={60} label={tr("预设名称")} value={sheet.name}
            onChange={onText("name")} placeholder={tr("例如：克制版润色")} />
          <Select disabled={readOnly} label={tr("适用场景")} value={sheet.feature} options={sceneOptions}
            onChange={(event) => assign("feature", event.target.value as AiFeature)} />
        </div>
        <div className="grid gap-3.5 @min-[540px]/dialog:grid-cols-2">
          <Select disabled={readOnly} label={tr("任务类型")} value={sheet.modelRole} hint={tr("只作分类。对话和写作都使用同一个默认模型。")}
            options={ROLE_PAIRS.map(([value, label]) => ({ value, label: tr(label) }))}
            onChange={(event) => assign("modelRole", event.target.value === "prose" ? "prose" : "chat")} />
          <div className="pt-1">
            <Slider min={0} max={2} step={0.05} disabled={readOnly} label={tr("温度")} value={sheet.temperature}
              hint={sheet.temperature.toFixed(2)} onChange={(next) => assign("temperature", next)} />
          </div>
        </div>
        {PROMPT_SLOTS.map((slot) => (
          <Textarea key={slot.key} rows={slot.rows} disabled={readOnly} value={sheet[slot.key]} onChange={onText(slot.key)}
            label={tr(slot.key === "systemPrompt" ? "系统提示词（system）" : "用户模板（user）")} placeholder={tr(slot.sample)} hint={tr(slot.note)} />
        ))}
        <Switch disabled={readOnly} checked={sheet.enabled} label={tr("启用这个预设")} hint={tr("停用后会回退到内置预设")}
          onChange={(checked) => assign("enabled", checked)} />
      </form>
    </Dialog>
  );
}
