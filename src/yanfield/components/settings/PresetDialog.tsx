"use client";

import { useEffect, useState } from "react";
import { Save } from "lucide-react";
import { Button, Dialog, Input, Select, Slider, Switch, Textarea } from "@/components/ui/kit";
import { apiPatch, apiPost, notifyDataChanged } from "@/lib/client/api";
import { getYanfieldLocale, translateFor, useT } from "@/lib/i18n";
import { PRESET_EN } from "@/lib/ai/preset-en";
import { AI_FEATURE_LABEL, type AiFeature, type PromptPreset } from "@/lib/types";

export interface PresetDialogProps {
  open: boolean; preset: PromptPreset | null; onClose: () => void; onSaved: (preset: PromptPreset) => void;
}

interface PresetDraft {
  name: string; feature: AiFeature; modelRole: "chat" | "prose"; temperature: number;
  systemPrompt: string; userTemplate: string; enabled: boolean;
}

const INITIAL: PresetDraft = { name: "", feature: "chat", modelRole: "chat", temperature: 0.8, systemPrompt: "", userTemplate: "", enabled: true };
const ROLE_CHOICES = [
  { value: "chat", label: "通用任务（默认）" },
  { value: "prose", label: "长文任务（可选）" },
];

function initialDraft(preset: PromptPreset | null): PresetDraft {
  if (!preset) return INITIAL;
  const locale = getYanfieldLocale();
  const en = locale === "en" ? PRESET_EN[preset.name] : undefined;
  return {
    name: preset.isBuiltin ? translateFor(locale, preset.name) : preset.name,
    feature: preset.feature, modelRole: preset.modelRole, temperature: preset.temperature,
    systemPrompt: en?.systemPrompt ?? preset.systemPrompt, userTemplate: en?.userTemplate ?? preset.userTemplate, enabled: preset.enabled,
  };
}

export function PresetDialog({ open, preset, onClose, onSaved }: PresetDialogProps) {
  const tr = useT();
  const [draft, setDraft] = useState<PresetDraft>(INITIAL);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const readOnly = Boolean(preset?.isBuiltin);

  useEffect(() => {
    if (!open) return;
    setDraft(initialDraft(preset)); setError(null); setSaving(false);
  }, [open, preset]);

  const field = <K extends keyof PresetDraft>(key: K, value: PresetDraft[K]) => setDraft((old) => ({ ...old, [key]: value }));

  const save = async () => {
    const name = draft.name.trim();
    if (!name) { setError(tr("给预设起个名字吧，例如「更克制的润色」。")); return; }
    if (!draft.systemPrompt.trim() && !draft.userTemplate.trim()) { setError(tr("至少填写系统提示词或用户模板之一。")); return; }
    setSaving(true); setError(null);
    try {
      const payload = {
        name, feature: draft.feature, modelRole: draft.modelRole, temperature: draft.temperature,
        systemPrompt: draft.systemPrompt.trim(), userTemplate: draft.userTemplate.trim(), enabled: draft.enabled, novelId: preset?.novelId ?? null,
      };
      const saved = preset ? await apiPatch<PromptPreset>(`/api/presets/${preset.id}`, payload) : await apiPost<PromptPreset>("/api/presets", payload);
      notifyDataChanged("presets");
      onSaved(saved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("保存失败，请稍后再试。"));
    } finally {
      setSaving(false);
    }
  };

  const featureOptions = (Object.keys(AI_FEATURE_LABEL) as AiFeature[]).map((feature) => ({ value: feature, label: AI_FEATURE_LABEL[feature] }));
  const heading = readOnly ? tr("内置提示词（只读）") : preset ? tr("编辑提示词预设") : tr("新建提示词预设");

  return (
    <Dialog
      open={open} onClose={onClose} title={heading} width={680}
      description={tr("提示词是白盒的：你可以看到、改掉、恢复默认，AI 的行为由你决定。")}
      footer={<><Button variant="ghost" onClick={onClose} disabled={saving}>{tr("关闭")}</Button>{readOnly ? null : <Button variant="primary" icon={<Save className="size-4" />} onClick={() => void save()} loading={saving}>{tr("保存预设")}</Button>}</>}
    >
      <form className="space-y-3.5" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <div className="grid gap-3.5 @min-[540px]/dialog:grid-cols-2">
          <Input label={tr("预设名称")} autoFocus maxLength={60} value={draft.name} onChange={(event) => field("name", event.target.value)} placeholder={tr("例如：克制版润色")} error={error} disabled={readOnly} />
          <Select label={tr("适用场景")} value={draft.feature} disabled={readOnly} onChange={(event) => field("feature", event.target.value as AiFeature)} options={featureOptions.map((option) => ({ ...option, label: tr(option.label) }))} />
        </div>
        <div className="grid gap-3.5 @min-[540px]/dialog:grid-cols-2">
          <Select
            label={tr("任务类型")} value={draft.modelRole} disabled={readOnly}
            onChange={(event) => field("modelRole", event.target.value === "prose" ? "prose" : "chat")}
            options={ROLE_CHOICES.map((option) => ({ ...option, label: tr(option.label) }))}
            hint={tr("只作分类。对话和写作都使用同一个默认模型。")}
          />
          <div className="pt-1">
            <Slider label={tr("温度")} min={0} max={2} step={0.05} value={draft.temperature} hint={draft.temperature.toFixed(2)} disabled={readOnly} onChange={(value) => field("temperature", value)} />
          </div>
        </div>
        <Textarea
          label={tr("系统提示词（system）")} rows={5} value={draft.systemPrompt} disabled={readOnly} onChange={(event) => field("systemPrompt", event.target.value)}
          placeholder={tr("定义角色、语气、禁止事项……")} hint={tr("支持占位符：{{novelTitle}} {{genre}} {{context}} {{chapter}} {{selection}} {{words}} 等。")}
        />
        <Textarea label={tr("用户模板（user）")} rows={5} value={draft.userTemplate} disabled={readOnly} onChange={(event) => field("userTemplate", event.target.value)} placeholder={tr("把任务与素材拼成一次请求……")} hint={tr("留空则走该场景的默认模板。")} />
        <Switch checked={draft.enabled} disabled={readOnly} onChange={(checked) => field("enabled", checked)} label={tr("启用这个预设")} hint={tr("停用后会回退到内置预设")} />
      </form>
    </Dialog>
  );
}
