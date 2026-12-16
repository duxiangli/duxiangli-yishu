"use client";

import { useEffect, useId, useState } from "react";
import { ArrowUpRight, Save } from "lucide-react";
import { Button, Dialog, Input, Switch } from "@/components/ui/kit";
import { apiPatch, apiPost, notifyDataChanged } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import type { ProviderPreset } from "@/lib/defaults";
import type { ModelOption, ProviderConfig, ProviderKind } from "@/lib/types";
import { isStandaloneApp } from "@/lib/app-mode";
import { ProviderModelsField } from "./ProviderModelsField";
import { PROVIDER_KINDS } from "./settings-utils";

export interface ProviderDialogProps {
  open: boolean;
  provider: (ProviderConfig & { apiKeyMasked?: string; hasKey?: boolean }) | null;
  preset?: ProviderPreset | null;
  onClose: () => void;
  onSaved: (provider: ProviderConfig) => void;
}

interface FormState {
  kind: ProviderKind; name: string; baseUrl: string; apiKey: string; models: ModelOption[]; enabled: boolean;
}

const DEFAULT_KIND: ProviderKind = "deepseek";
const DEFAULT_URL = PROVIDER_KINDS.find((entry) => entry.value === "deepseek")?.defaultBaseUrl ?? "https://api.deepseek.com";
const FRESH_FORM: FormState = { kind: DEFAULT_KIND, name: "", baseUrl: DEFAULT_URL, apiKey: "", models: [], enabled: true };
const DEEPSEEK_URL = /^https?:\/\/api\.deepseek\.com(?:\/|$)/i;
const LOCAL_URL = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/|$)/i;

function stateFrom(provider: ProviderConfig | null, preset: ProviderPreset | null | undefined): FormState {
  if (provider) {
    return {
      kind: provider.kind === "demo" ? DEFAULT_KIND : provider.kind,
      name: provider.name, baseUrl: provider.baseUrl, apiKey: "", models: provider.models, enabled: provider.enabled,
    };
  }
  if (preset) {
    return { kind: DEFAULT_KIND, name: preset.name, baseUrl: preset.baseUrl || DEFAULT_URL, apiKey: "", models: preset.models, enabled: true };
  }
  return FRESH_FORM;
}

export function ProviderDialog({ open, provider, preset, onClose, onSaved }: ProviderDialogProps) {
  const tr = useT();
  const urlFieldId = useId();
  const [form, setForm] = useState<FormState>(FRESH_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm(stateFrom(provider, preset)); setError(null); setSaving(false);
  }, [open, provider, preset]);

  const assign = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((current) => ({ ...current, [key]: value }));

  const save = async () => {
    const name = form.name.trim();
    const managed = form.kind === "harness";
    if (!name) { setError(tr("给这个服务起个名字吧，例如「本地推理」或「模型网关」。")); return; }
    if (!managed && !form.baseUrl.trim()) { setError(tr("请填写接口地址（Base URL）。")); return; }
    setSaving(true); setError(null);
    try {
      const body = {
        kind: managed ? form.kind : DEFAULT_KIND,
        name,
        baseUrl: managed ? form.baseUrl.trim() || "harness:deepseek" : form.baseUrl.trim(),
        models: form.models,
        enabled: form.enabled,
      };
      const secret = form.apiKey.trim();
      const saved = provider
        ? await apiPatch<ProviderConfig>(`/api/providers/${provider.id}`, secret ? { ...body, apiKey: secret } : body)
        : await apiPost<ProviderConfig>("/api/providers", { ...body, apiKey: secret });
      notifyDataChanged("providers");
      onSaved(saved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("保存失败，请稍后再试。"));
    } finally {
      setSaving(false);
    }
  };

  const trimmed = form.baseUrl.trim();
  const officialUrl = DEEPSEEK_URL.test(trimmed);
  const localUrl = LOCAL_URL.test(trimmed);
  const looksOfficial = officialUrl && (!form.name.trim() || /deepseek/i.test(form.name.trim()));
  const managed = form.kind === "harness";

  const keyHint = provider
    ? tr("当前密钥：{key}；留空表示不修改。", { key: provider.hasKey ? provider.apiKeyMasked || tr("已设置") : tr("未设置") })
    : localUrl
      ? tr("本地推理端点通常无需 API Key；如已配置鉴权密钥也可在此填入，密钥仅存于本机加密凭据库。")
      : tr("密钥写入独立凭据库（secrets.enc.json），不会进入书稿数据库，也不会上传到任何服务器。");

  const description = managed
    ? tr("这一项走宿主中已经配置好的模型路由，不需要再填 API Key。")
    : isStandaloneApp()
      ? tr("配置 OpenAI 兼容协议的云端模型服务，或把接口地址指向本地推理端点（如 Ollama / LM Studio / vLLM）。")
      : tr("配置 OpenAI 兼容协议的模型服务或本地推理端点，添加模型后即可用于对话与写作。");

  const endpointHint = looksOfficial
    ? tr("已匹配 DeepSeek 官方接口，支持账户余额查询。")
    : localUrl
      ? tr("已识别为本地推理端点，可直接无 Key 拉取模型列表或手动添加模型 ID。")
      : tr("填写 OpenAI 兼容接口地址（通常以 /v1 结尾），支持云端与本地服务。");

  const presetIntro = preset && !provider && looksOfficial ? (
    <div className="border border-line bg-surface-2/70 px-3 py-2.5 rounded-md">
      <p className="leading-5 text-ink-3 text-[11.5px]">{tr(preset.description)}</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] leading-4 mt-1.5">
        {preset.keyUrl ? <a href={preset.keyUrl} target="_blank" rel="noreferrer" className="items-center gap-1 text-accent hover:underline inline-flex">{tr("去 DeepSeek 控制台申请 API Key")}<ArrowUpRight className="size-3" aria-hidden /></a> : null}
        {preset.note ? <span className="text-ink-3">{tr(preset.note)}</span> : null}
      </div>
    </div>
  ) : managed ? (
    <p className="border border-line bg-surface-2/70 px-3 py-2.5 text-[11.5px] leading-5 text-ink-3 rounded-md">{tr("模型由宿主环境提供。写作、审阅和资料整理都走当前 profile 里的模型，书稿仍保存在本机。")}</p>
  ) : (
    <p className="border border-line bg-surface-2/70 px-3 py-2.5 text-[11.5px] leading-5 text-ink-3 rounded-md">{tr("支持标准 OpenAI 兼容协议：可接入多平台云端模型服务，也可指向本地推理端点（如 http://127.0.0.1:1234/v1）。")}</p>
  );

  const keyLabel = provider ? tr("API Key（可选）") : localUrl ? tr("API Key（本地服务可留空）") : tr("API Key");
  const keyPlaceholder = provider ? tr("留空表示不修改") : localUrl ? tr("本地服务通常无需填写") : "sk-…";

  return (
    <Dialog
      open={open} onClose={onClose} title={tr("编辑模型服务")} width={620} description={description}
      footer={<><Button variant="ghost" onClick={onClose} disabled={saving}>{tr("取消")}</Button><Button variant="primary" icon={<Save className="size-4" />} onClick={() => void save()} loading={saving}>{tr("保存")}</Button></>}
    >
      <form className="space-y-3.5" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        {presetIntro}
        <div className="gap-3.5 @min-[540px]/dialog:grid-cols-2 grid">
          <Input label={tr("名称")} autoFocus maxLength={40} value={form.name} onChange={(event) => assign("name", event.target.value)} placeholder={tr("例如：本地推理 / 自定义网关")} error={error} />
          {managed ? null : (
            <div className="space-y-1.5 min-w-0">
              <Input
                id={urlFieldId} label={tr("接口地址")} value={form.baseUrl} onChange={(event) => assign("baseUrl", event.target.value)}
                placeholder="https://api.example.com/v1" spellCheck={false} aria-describedby={`${urlFieldId}-note`}
              />
              <p id={`${urlFieldId}-note`} className="text-[11px] leading-relaxed text-ink-3 break-words">{endpointHint}</p>
            </div>
          )}
        </div>
        {managed ? null : (
          <>
            <Input
              id="provider-api-key" label={keyLabel} type="password" autoComplete="off" value={form.apiKey}
              onChange={(event) => assign("apiKey", event.target.value)} placeholder={keyPlaceholder} aria-describedby="provider-api-key-hint"
            />
            <p id="provider-api-key-hint" className="break-words text-[11px] leading-relaxed text-ink-3 -mt-0.5">{keyHint}</p>
          </>
        )}
        <ProviderModelsField models={form.models} onChange={(models) => assign("models", models)} kind={form.kind} baseUrl={form.baseUrl} apiKey={form.apiKey} providerId={provider?.id ?? null} />
        <div className="items-center justify-between rounded-md border border-line bg-surface-2 px-3 py-2.5 flex">
          <Switch checked={form.enabled} onChange={(checked) => assign("enabled", checked)} label={tr("启用这个服务")} hint={tr("停用后不会出现在默认模型选择里")} />
        </div>
      </form>
    </Dialog>
  );
}
