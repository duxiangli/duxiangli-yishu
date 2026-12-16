"use client";

import { useMemo, useRef, useState } from "react";
import { ChevronDown, Cpu, KeyRound, Pencil, Plus, RefreshCw, Server, Trash, TriangleAlert, Zap } from "lucide-react";
import { Badge, Button, Card, ConfirmDialog, IconButton, Spinner, Switch, useToast } from "@/components/ui/kit";
import { apiDelete, apiPatch, apiPost, notifyDataChanged, useApi, useDataChanged } from "@/lib/client/api";
import type { AiProfilesStatePublic } from "@/lib/ai/providers/types";
import { providerShowsBalance, type ProviderBalance } from "@/lib/ai/balance";
import type { AppSettings, ProviderConfig } from "@/lib/types";
import { useT, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";
import { MultiProviderGatewayCard, type GatewayCardHandle } from "./MultiProviderGatewayCard";
import { ProviderDialog } from "./ProviderDialog";
import { providerKindLabel } from "./settings-utils";

export interface ProvidersSectionProps {
  settings: AppSettings | undefined;
  update: (patch: Partial<AppSettings>) => void;
}

type ProviderEntry = ProviderConfig & { apiKeyMasked?: string; hasKey?: boolean };
type GatewayEntry = AiProfilesStatePublic["profiles"][number];
interface ProviderListAnswer { items: ProviderEntry[]; }
interface TestOutcome { ok: boolean; message: string; latencyMs?: number; }

const MODEL_JOIN = "\u001f";
const packModel = (providerId: string, model: string) => `${providerId}${MODEL_JOIN}${model}`;
const unpackModel = (raw: string) => {
  const cut = raw.indexOf(MODEL_JOIN);
  return cut < 0 ? null : { providerId: raw.slice(0, cut), model: raw.slice(cut + 1) };
};

function DefaultModelPicker({
  profiles, active, providers, value, currentProvider, currentModel, contextWindow, anyAvailable, onChoose, tr,
}: {
  profiles: GatewayEntry[]; active: GatewayEntry | null; providers: ProviderEntry[]; value: string;
  currentProvider: ProviderEntry | undefined; currentModel: ProviderEntry["models"][number] | undefined;
  contextWindow: number | undefined; anyAvailable: boolean; onChoose: (value: string) => void; tr: Translate;
}) {
  const suffix = typeof contextWindow === "number" && contextWindow > 0 ? tr(" · 上下文约 {tokens}K tokens", { tokens: Math.round(contextWindow / 1000) }) : "";
  const caption = active
    ? `${tr("当前：{provider} · {model}", { provider: active.name, model: active.model })}${suffix}`
    : currentProvider && currentModel
      ? `${tr("当前：{provider} · {model}", { provider: tr(currentProvider.name), model: currentModel.label })}${suffix}`
      : tr("选择一个模型后，AI 面板与所有写作任务都会使用它。");
  return (
    <Card className="p-4">
      <h3 className="font-medium text-ink text-[13px]">{tr("默认模型")}</h3>
      <p className="text-[11.5px] leading-5 text-ink-3 mt-1">{tr("AI 对话与写作任务都使用这个模型；可随时切换。")}</p>
      {!anyAvailable ? (
        <p className="rounded-md border border-dashed border-line bg-surface-2/50 px-3 py-2.5 text-[11.5px] leading-5 text-ink-3 mt-3">{tr("还没有可用的模型：请先在下方多平台模型档位或模型服务中添加并启用一个档位，并至少保留一个可用模型。")}</p>
      ) : (
        <>
          <div className="mt-3 relative">
            <select
              aria-label={tr("默认模型")} value={value} onChange={(event) => onChoose(event.target.value)}
              className="w-full cursor-pointer appearance-none rounded-md border border-line bg-surface px-3 pr-8 text-sm text-ink outline-none transition-colors duration-200 focus:border-accent/60 focus:ring-2 focus:ring-accent/10 h-9"
            >
              <option value="">{tr("未选择")}</option>
              {profiles.map((profile) => {
                const modelList = profile.models && profile.models.length > 0 ? profile.models : [profile.model];
                return (
                  <optgroup key={`gw:${profile.id}`} label={`${profile.name} (${profile.protocol})`}>
                    {modelList.map((modelId) => <option key={modelId} value={packModel(`gw:${profile.id}`, modelId)}>{modelId}</option>)}
                  </optgroup>
                );
              })}
              {providers.map((provider) => (
                <optgroup key={provider.id} label={tr(provider.name)} disabled={!provider.enabled || provider.available === false}>
                  {provider.models.map((model) => <option key={model.id} value={packModel(provider.id, model.id)}>{tr(model.label)}</option>)}
                </optgroup>
              ))}
            </select>
            <ChevronDown className="absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-3 pointer-events-none" aria-hidden />
          </div>
          <p className="text-[10.5px] leading-5 text-ink-3 mt-1.5">{caption}</p>
        </>
      )}
    </Card>
  );
}

function HistoryRow({
  provider, result, balance, balanceBusy, balanceError, toggling, testing, tr, onBalance, onToggle, onTest, onEdit, onRemove,
}: {
  provider: ProviderEntry; result: TestOutcome | undefined; balance: ProviderBalance | undefined;
  balanceBusy: boolean; balanceError: string | undefined; toggling: boolean; testing: boolean; tr: Translate;
  onBalance: () => void; onToggle: (checked: boolean) => void; onTest: () => void; onEdit: () => void; onRemove: () => void;
}) {
  const kindText = provider.kind === "demo" ? tr("离线演示模式") : providerKindLabel(provider.kind);
  const showBalance = providerShowsBalance(provider);
  return (
    <div className={cn("rounded-md border border-line bg-surface-2/40 p-2.5", !provider.enabled && "opacity-60")}>
      <div className="items-start gap-3 flex">
        <span className="size-8 shrink-0 items-center justify-center rounded-sm bg-surface-2 text-ink-3 flex"><Server className="size-4" aria-hidden /></span>
        <div className="flex-1 min-w-0">
          <div className="flex-wrap items-center gap-1.5 flex">
            <span className="text-[13px] font-medium text-ink truncate">{tr(provider.name)}</span>
            {provider.name !== kindText ? <Badge tone="default">{kindText}</Badge> : null}
            <Badge tone="jade">{tr("{count} 个模型", { count: provider.models.length })}</Badge>
            {result ? <Badge tone={result.ok ? "success" : "danger"}>{result.ok ? tr("连接正常") : tr("连接失败")}</Badge> : null}
          </div>
          {provider.kind === "harness" ? (
            provider.available === false ? <p className="text-[11px] text-warning mt-1">{tr(provider.unavailableReason ?? "这条路由暂时不可用")}</p> : null
          ) : (
            <p className="truncate font-mono text-[10.5px] text-ink-3 mt-1">{provider.baseUrl || tr("本地演示 · 无需网络")}</p>
          )}
          {provider.hasKey ? <p className="inline-flex items-center gap-0.5 text-[10px] text-jade mt-0.5"><KeyRound className="size-2.5" aria-hidden />{provider.apiKeyMasked || tr("已配密钥")}</p> : null}
          {provider.models.length > 0 ? (
            <details className="text-[11px] text-ink-3 mt-1.5">
              <summary className="cursor-pointer">{tr("模型列表")}</summary>
              <div className="flex flex-wrap gap-1 mt-1">
                {provider.models.slice(0, 5).map((model) => <span key={model.id} className="bg-surface-2 px-1.5 py-0.5 text-[10px] text-ink-3 rounded-sm">{tr(model.label)}</span>)}
                {provider.models.length > 5 ? <span className="py-0.5 text-[10px] text-ink-3 px-1">+{provider.models.length - 5}</span> : null}
              </div>
            </details>
          ) : null}
          {showBalance ? (
            <div className="space-y-1.5 text-[11px] mt-2.5">
              <div className="flex-wrap items-center gap-x-2.5 gap-y-1.5 flex">
                <Button size="sm" variant="secondary" loading={balanceBusy} onClick={onBalance}>{balance ? tr("刷新余额") : tr("查询余额")}</Button>
                {balance ? <span className="text-ink-2">{balance.isAvailable ? tr("账户可用") : tr("余额不足")} · {balance.balances.map((entry) => `${entry.currency} ${entry.total}`).join(" / ")}</span> : null}
              </div>
              {balance ? (
                <>
                  <p className="text-ink-3">{balance.balances.map((entry) => tr("{currency} 充值 {toppedUp} · 赠送 {granted}", { currency: entry.currency, toppedUp: entry.toppedUp, granted: entry.granted })).join(tr("；"))}</p>
                  <p className="text-ink-4">{tr("查询于 {time}", { time: new Date(balance.fetchedAt).toLocaleString() })}{balanceError ? tr("（刷新失败，显示上次结果）") : ""}</p>
                </>
              ) : null}
              {balanceError ? <p role="alert" className="text-danger">{balanceError}</p> : null}
            </div>
          ) : null}
          {result && !result.ok ? <p className="flex items-center gap-1 text-[10.5px] text-danger mt-1.5"><TriangleAlert className="size-3" aria-hidden />{result.message}</p> : null}
        </div>
        <div className="shrink-0 items-center gap-0.5 flex">
          <Switch checked={provider.enabled} disabled={toggling} onChange={onToggle} />
          {provider.kind !== "demo" ? (
            <>
              <IconButton label={tr("测试连通性")} size="sm" disabled={testing || provider.available === false} onClick={onTest}>{testing ? <Spinner size="sm" /> : <Zap className="size-3.5" />}</IconButton>
              {provider.kind !== "harness" ? <IconButton label={tr("编辑")} size="sm" onClick={onEdit}><Pencil className="size-3.5" /></IconButton> : null}
            </>
          ) : null}
          {provider.kind !== "harness" ? <IconButton label={tr("删除")} size="sm" onClick={onRemove}><Trash className="size-3.5" /></IconButton> : null}
        </div>
      </div>
    </div>
  );
}

export function ProvidersSection({ settings, update }: ProvidersSectionProps) {
  const tr = useT();
  const providersApi = useApi<ProviderListAnswer>("/api/providers");
  const gatewayApi = useApi<AiProfilesStatePublic>("/api/ai/providers");
  const { toast } = useToast();
  const gatewayRef = useRef<GatewayCardHandle>(null);

  useDataChanged(() => { void providersApi.refresh(); void gatewayApi.refresh(); }, ["providers"]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ProviderConfig | null>(null);
  const [removing, setRemoving] = useState<ProviderConfig | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, TestOutcome>>({});
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [balances, setBalances] = useState<Record<string, ProviderBalance>>({});
  const [balanceBusy, setBalanceBusy] = useState<Record<string, boolean>>({});
  const [balanceErrors, setBalanceErrors] = useState<Record<string, string>>({});

  const items: ProviderEntry[] = providersApi.data?.items ?? [];

  const failToast = (title: string, cause: unknown) =>
    toast({ title, description: cause instanceof Error ? cause.message : tr("请稍后再试"), tone: "error" });

  const loadBalance = async (provider: ProviderEntry) => {
    const key = `${provider.id}:${provider.baseUrl}`;
    setBalanceBusy((previous) => ({ ...previous, [key]: true }));
    setBalanceErrors((previous) => ({ ...previous, [key]: "" }));
    try {
      const value = await apiPost<ProviderBalance>(`/api/providers/${encodeURIComponent(provider.id)}/balance`);
      setBalances((previous) => ({ ...previous, [key]: value }));
    } catch (error) {
      setBalanceErrors((previous) => ({ ...previous, [key]: error instanceof Error ? error.message : tr("余额查询失败") }));
    } finally {
      setBalanceBusy((previous) => ({ ...previous, [key]: false }));
    }
  };

  const flipProvider = async (provider: ProviderEntry, enabled: boolean) => {
    setTogglingId(provider.id);
    try {
      await apiPatch<ProviderConfig>(`/api/providers/${provider.id}`, { enabled });
      await providersApi.refresh(); notifyDataChanged("providers");
    } catch (cause) { failToast(tr("切换失败"), cause); } finally { setTogglingId(null); }
  };

  const probeProvider = async (provider: ProviderEntry) => {
    setTestingId(provider.id);
    try {
      const value = await apiPost<TestOutcome>(`/api/providers/${provider.id}/test`, {});
      setResults((previous) => ({ ...previous, [provider.id]: value }));
      const latency = typeof value.latencyMs === "number" ? ` · ${value.latencyMs}ms` : "";
      toast({ title: value.ok ? tr("连接正常") : tr("连接失败"), description: `${value.message}${latency}`, tone: value.ok ? "success" : "error" });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : tr("测试请求失败");
      setResults((previous) => ({ ...previous, [provider.id]: { ok: false, message } }));
      toast({ title: tr("连接失败"), description: message, tone: "error" });
    } finally {
      setTestingId(null);
    }
  };

  const eraseProvider = async () => {
    if (!removing) return;
    setDeleting(true);
    try {
      await apiDelete(`/api/providers/${removing.id}`);
      await providersApi.refresh(); notifyDataChanged("providers");
      toast({ title: tr("已删除"), description: tr("「{name}」已移除", { name: removing.name }), tone: "success" });
      setRemoving(null);
    } catch (cause) { failToast(tr("删除失败"), cause); } finally { setDeleting(false); }
  };

  const enabledProfiles = useMemo(
    () => (gatewayApi.data?.profiles ?? []).filter((profile) => profile.enabled && ((profile.models && profile.models.length > 0) || Boolean(profile.model.trim()))),
    [gatewayApi.data?.profiles],
  );
  const activeProfile = useMemo(
    () => enabledProfiles.find((profile) => profile.id === gatewayApi.data?.defaultProfileId) ?? enabledProfiles[0] ?? null,
    [enabledProfiles, gatewayApi.data?.defaultProfileId],
  );
  const liveProviders = items.filter((provider) => provider.enabled && provider.available !== false && provider.models.length > 0);
  const anyAvailable = enabledProfiles.length > 0 || liveProviders.length > 0;
  const chosen = settings?.models.chat;
  const currentValue = activeProfile
    ? packModel(`gw:${activeProfile.id}`, activeProfile.model)
    : chosen?.providerId && chosen.model ? packModel(chosen.providerId, chosen.model) : "";
  const pickerProviders = items.filter((provider) => provider.models.length > 0 && ((provider.enabled && provider.available !== false) || provider.id === chosen?.providerId));
  const currentProvider = items.find((provider) => provider.id === chosen?.providerId);
  const currentModel = currentProvider?.models.find((model) => model.id === chosen?.model);
  const contextWindow = activeProfile ? activeProfile.contextWindow : currentModel?.contextWindow;

  const afterSave = async (provider: ProviderConfig) => {
    setDialogOpen(false);
    await Promise.all([providersApi.refresh(), gatewayApi.refresh()]);
    toast({ title: editing ? tr("已更新") : tr("已添加"), description: provider.name, tone: "success" });
    if (!settings || !provider.enabled || !provider.models[0] || activeProfile) return;
    const chat = settings.models.chat;
    const invalid = !chat.providerId || !chat.model || !items.some((entry) => entry.id === chat.providerId && entry.enabled && entry.models.some((model) => model.id === chat.model));
    if (invalid) {
      const next = { providerId: provider.id, model: provider.models[0].id };
      update({ models: { chat: next, prose: next } });
    }
  };

  const switchDefault = async (value: string) => {
    if (!settings) return;
    if (!value) {
      const cleared = { providerId: null, model: "" };
      update({ models: { chat: cleared, prose: cleared } });
      return;
    }
    const parsed = unpackModel(value);
    if (!parsed) return;
    if (parsed.providerId.startsWith("gw:")) {
      const profileId = parsed.providerId.slice(3);
      try {
        const next = await apiPatch<AiProfilesStatePublic>("/api/ai/providers", { defaultProfileId: profileId, profile: { id: profileId, model: parsed.model } });
        gatewayApi.setData(next);
        notifyDataChanged("providers");
        toast({ title: tr("默认模型已切换"), description: parsed.model, tone: "success" });
      } catch (cause) { failToast(tr("切换失败"), cause); }
      return;
    }
    const next = { providerId: parsed.providerId, model: parsed.model };
    update({ models: { chat: next, prose: next } });
  };

  const busyRefresh = Boolean(providersApi.loading || gatewayApi.loading);

  return (
    <div className="space-y-4">
      <div className="flex-wrap items-start justify-between gap-3 md:flex hidden">
        <div className="min-w-0">
          <h2 className="text-lg text-ink font-serif">{tr("模型服务")}</h2>
          <p className="max-w-[62ch] text-[12px] leading-6 text-ink-3 mt-1">{tr("多平台模型档位与历史服务记录统一管理：支持 DeepSeek、Qwen、OpenAI 兼容 / 本地推理、Anthropic、Gemini 与 Ollama。")}</p>
        </div>
      </div>

      <DefaultModelPicker
        profiles={enabledProfiles} active={activeProfile} providers={pickerProviders} value={currentValue}
        currentProvider={currentProvider} currentModel={currentModel} contextWindow={contextWindow} anyAvailable={anyAvailable}
        onChoose={(value) => void switchDefault(value)} tr={tr}
      />

      <Card className="p-3.5 text-[12px] text-ink space-y-3" data-yf-providers-panel>
        <div className="flex-wrap items-center justify-between gap-2 flex">
          <div className="min-w-0">
            <div className="items-center gap-1.5 font-medium text-ink flex"><Cpu className="text-accent size-4" /><span>{tr("模型服务")}</span></div>
            <p className="hidden text-[11px] text-ink-3 md:block mt-0.5">{tr("多平台协议网关（5 协议）与历史服务记录统一列表管理，支持开关、编辑、删除与密钥掩码。")}</p>
          </div>
          <div className="shrink-0 items-center gap-1.5 flex">
            <IconButton label={tr("刷新模型列表")} size="sm" disabled={busyRefresh} onClick={() => void Promise.all([providersApi.refresh(), gatewayApi.refresh()]).then(() => notifyDataChanged("providers"))}>
              <RefreshCw className={cn("size-3.5", busyRefresh && "animate-spin")} />
            </IconButton>
            <Button size="sm" variant="secondary" onClick={() => gatewayRef.current?.openCreate()} icon={<Plus className="size-3.5" />}>{tr("新增模型档位")}</Button>
          </div>
        </div>

        <MultiProviderGatewayCard ref={gatewayRef} embedded />

        {providersApi.error ? (
          <div className="items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger/5 p-2.5 flex">
            <p className="text-danger text-[12px]">{tr("模型服务加载失败：{error}", { error: providersApi.error })}</p>
            <Button variant="ghost" size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void providersApi.refresh()}>{tr("重试")}</Button>
          </div>
        ) : items.length === 0 ? null : (
          <div className="space-y-2">
            <div className="font-medium text-ink-2 text-[11px]">{tr("历史服务记录")}</div>
            {items.slice().sort((a, b) => Number(a.kind === "demo") - Number(b.kind === "demo")).map((provider) => {
              const key = `${provider.id}:${provider.baseUrl}`;
              return (
                <HistoryRow
                  key={provider.id} provider={provider} result={results[provider.id]} balance={balances[key]}
                  balanceBusy={Boolean(balanceBusy[key])} balanceError={balanceErrors[key]}
                  toggling={togglingId === provider.id} testing={testingId === provider.id} tr={tr}
                  onBalance={() => void loadBalance(provider)} onToggle={(checked) => void flipProvider(provider, checked)}
                  onTest={() => void probeProvider(provider)} onEdit={() => { setEditing(provider); setDialogOpen(true); }}
                  onRemove={() => setRemoving(provider)}
                />
              );
            })}
          </div>
        )}

        <details className="border-t border-line pt-2.5 text-[11px] text-ink-3 md:block hidden">
          <summary className="cursor-pointer">{tr("环境变量配置")}</summary>
          <p className="mt-1">{tr("历史 DeepSeek 渠道仍兼容启动环境变量 DEEPSEEK_API_KEY；新档位请在上方统一新增弹窗中填写密钥。")}</p>
        </details>
      </Card>

      <ProviderDialog open={dialogOpen} provider={editing} preset={null} onClose={() => setDialogOpen(false)} onSaved={(provider) => void afterSave(provider)} />
      <ConfirmDialog
        open={removing !== null} title={tr("删除模型服务「{name}」", { name: removing?.name ?? "" })}
        description={tr("删除后，绑定到它的默认模型会失效，但不会影响已写好的章节。")} confirmText={tr("删除服务")}
        danger loading={deleting} onConfirm={() => void eraseProvider()} onClose={() => setRemoving(null)}
      />
    </div>
  );
}
