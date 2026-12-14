"use client";

import * as React from "react";
import { ChevronDown, Cpu, KeyRound, Pencil, Plus, RefreshCw, Server, Trash, TriangleAlert, Zap } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  IconButton,
  Spinner,
  Switch,
  useToast,
} from "@/components/ui/kit";
import { apiDelete, apiPatch, apiPost, notifyDataChanged, useApi, useDataChanged } from "@/lib/client/api";
import type { AiProfilesStatePublic } from "@/lib/ai/providers/types";
import type { AppSettings, ProviderConfig } from "@/lib/types";
import { providerShowsBalance, type ProviderBalance } from "@/lib/ai/balance";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import { MultiProviderGatewayCard, type GatewayCardHandle } from "./MultiProviderGatewayCard";
import { ProviderDialog } from "./ProviderDialog";
import { providerKindLabel } from "./settings-utils";

export interface ProvidersSectionProps {
  settings: AppSettings | undefined;
  update: (patch: Partial<AppSettings>) => void;
}

interface ProviderListResponse {
  /** GET /api/providers 一律脱敏回传：apiKey 恒为空串，另带掩码与是否有密钥标记。 */
  items: Array<ProviderConfig & { apiKeyMasked?: string; hasKey?: boolean }>;
}

interface TestResult {
  ok: boolean;
  message: string;
  latencyMs?: number;
}

/** 默认模型下拉的 value 分隔符（Provider id 与 model id 用控制字符拼接）。 */
const MODEL_SEP = "\u001f";

export function ProvidersSection({ settings, update }: ProvidersSectionProps) {
  const tr = useT();
  const providersApi = useApi<ProviderListResponse>("/api/providers");
  const gatewayApi = useApi<AiProfilesStatePublic>("/api/ai/providers");
  const { toast } = useToast();
  const gatewayRef = React.useRef<GatewayCardHandle>(null);

  useDataChanged(() => {
    void providersApi.refresh();
    void gatewayApi.refresh();
  }, ["providers"]);

  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<ProviderConfig | null>(null);
  const [removing, setRemoving] = React.useState<ProviderConfig | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const [testingId, setTestingId] = React.useState<string | null>(null);
  const [testResults, setTestResults] = React.useState<Record<string, TestResult>>({});
  const [togglingId, setTogglingId] = React.useState<string | null>(null);

  const [balances,setBalances]=React.useState<Record<string,ProviderBalance>>({});
  const [balanceLoading,setBalanceLoading]=React.useState<Record<string,boolean>>({});
  const [balanceErrors,setBalanceErrors]=React.useState<Record<string,string>>({});
  const queryBalance=async(provider:ProviderConfig)=>{
    const key = `${provider.id}:${provider.baseUrl}`;
    setBalanceLoading(prev=>({...prev,[key]:true}));setBalanceErrors(prev=>({...prev,[key]:""}));
    try{const value=await apiPost<ProviderBalance>(`/api/providers/${encodeURIComponent(provider.id)}/balance`);setBalances(prev=>({...prev,[key]:value}));}
    catch(error){setBalanceErrors(prev=>({...prev,[key]:error instanceof Error?error.message:tr("余额查询失败")}));}
    finally{setBalanceLoading(prev=>({...prev,[key]:false}));}
  };
  const items = providersApi.data?.items ?? [];

  const openEdit = (provider: ProviderConfig) => {
    setEditing(provider);
    setDialogOpen(true);
  };

  const closeDialog = () => {
    setDialogOpen(false);
  };

  const toggle = async (provider: ProviderConfig, enabled: boolean) => {
    setTogglingId(provider.id);
    try {
      await apiPatch<ProviderConfig>(`/api/providers/${provider.id}`, { enabled });
      await providersApi.refresh();
      notifyDataChanged("providers");
    } catch (cause) {
      toast({
        title: tr("切换失败"),
        description: cause instanceof Error ? cause.message : tr("请稍后再试"),
        tone: "error",
      });
    } finally {
      setTogglingId(null);
    }
  };

  const test = async (provider: ProviderConfig) => {
    setTestingId(provider.id);
    try {
      const result = await apiPost<TestResult>(`/api/providers/${provider.id}/test`, {});
      setTestResults((previous) => ({ ...previous, [provider.id]: result }));
      toast({
        title: result.ok ? tr("连接正常") : tr("连接失败"),
        description: `${result.message}${typeof result.latencyMs === "number" ? ` · ${result.latencyMs}ms` : ""}`,
        tone: result.ok ? "success" : "error",
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : tr("测试请求失败");
      setTestResults((previous) => ({ ...previous, [provider.id]: { ok: false, message } }));
      toast({ title: tr("连接失败"), description: message, tone: "error" });
    } finally {
      setTestingId(null);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setDeleting(true);
    try {
      await apiDelete(`/api/providers/${removing.id}`);
      await providersApi.refresh();
      notifyDataChanged("providers");
      toast({ title: tr("已删除"), description: tr("「{name}」已移除", { name: removing.name }), tone: "success" });
      setRemoving(null);
    } catch (cause) {
      toast({
        title: tr("删除失败"),
        description: cause instanceof Error ? cause.message : tr("请稍后再试"),
        tone: "error",
      });
    } finally {
      setDeleting(false);
    }
  };

  const onSaved = async (provider: ProviderConfig) => {
    setDialogOpen(false);
    await Promise.all([providersApi.refresh(), gatewayApi.refresh()]);
    toast({ title: editing ? tr("已更新") : tr("已添加"), description: provider.name, tone: "success" });
    // 启用服务且带模型时，若当前未配置默认模型（且无活跃多平台档位）则顺手设为默认
    if (settings && provider.enabled && provider.models[0] && !activeGatewayProfile) {
      const currentInvalid =
        !settings.models.chat.providerId ||
        !settings.models.chat.model ||
        !items.some(
          (item) =>
            item.id === settings.models.chat.providerId &&
            item.enabled &&
            item.models.some((model) => model.id === settings.models.chat.model),
        );
      if (currentInvalid) {
        const next = { providerId: provider.id, model: provider.models[0].id };
        update({ models: { chat: next, prose: next } });
      }
    }
  };

  const enabledGatewayProfiles = React.useMemo(
    () =>
      (gatewayApi.data?.profiles ?? []).filter(
        (profile) => profile.enabled && ((profile.models && profile.models.length > 0) || Boolean(profile.model.trim())),
      ),
    [gatewayApi.data?.profiles],
  );
  const activeGatewayProfile = React.useMemo(
    () =>
      enabledGatewayProfiles.find((profile) => profile.id === gatewayApi.data?.defaultProfileId) ??
      enabledGatewayProfiles[0] ??
      null,
    [enabledGatewayProfiles, gatewayApi.data?.defaultProfileId],
  );
  const activeProviders = items.filter((provider) => provider.enabled && provider.available !== false && provider.models.length > 0);
  const hasAnyAvailableModel = enabledGatewayProfiles.length > 0 || activeProviders.length > 0;
  const defaultSelection = settings?.models.chat;
  const currentDefault = activeGatewayProfile
    ? `gw:${activeGatewayProfile.id}${MODEL_SEP}${activeGatewayProfile.model}`
    : defaultSelection?.providerId && defaultSelection.model
      ? `${defaultSelection.providerId}${MODEL_SEP}${defaultSelection.model}`
      : "";
  const modelProviders = items.filter(
    (provider) => provider.models.length > 0 && ((provider.enabled && provider.available !== false) || provider.id === defaultSelection?.providerId),
  );
  const currentProvider = items.find((provider) => provider.id === defaultSelection?.providerId);
  const currentModel = currentProvider?.models.find((model) => model.id === defaultSelection?.model);
  const currentContextWindow = activeGatewayProfile ? activeGatewayProfile.contextWindow : currentModel?.contextWindow;

  const changeDefaultModel = async (value: string) => {
    if (!settings) return;
    if (!value) {
      const cleared = { providerId: null, model: "" };
      update({ models: { chat: cleared, prose: cleared } });
      return;
    }
    const splitAt = value.indexOf(MODEL_SEP);
    if (splitAt < 0) return;
    const rawProvider = value.slice(0, splitAt);
    const modelId = value.slice(splitAt + 1);
    if (rawProvider.startsWith("gw:")) {
      const profileId = rawProvider.slice(3);
      try {
        const next = await apiPatch<AiProfilesStatePublic>("/api/ai/providers", {
          defaultProfileId: profileId,
          profile: { id: profileId, model: modelId },
        });
        gatewayApi.setData(next);
        notifyDataChanged("providers");
        toast({ title: tr("默认模型已切换"), description: modelId, tone: "success" });
      } catch (cause) {
        toast({
          title: tr("切换失败"),
          description: cause instanceof Error ? cause.message : tr("请稍后再试"),
          tone: "error",
        });
      }
      return;
    }
    const next = { providerId: rawProvider, model: modelId };
    update({ models: { chat: next, prose: next } });
  };

  return (
    <div className="space-y-4">
      {/* 窄屏隐藏这层重复的「模型服务」大标题与长介绍，面板自带唯一标题 */}
      <div className="hidden flex-wrap items-start justify-between gap-3 md:flex">
        <div className="min-w-0">
          <h2 className="font-serif text-lg text-ink">{tr("模型服务")}</h2>
          <p className="mt-1 max-w-[62ch] text-[12px] leading-6 text-ink-3">
            {tr("多平台模型档位与历史服务记录统一管理：支持 DeepSeek、Qwen、OpenAI 兼容 / 本地推理、Anthropic、Gemini 与 Ollama。")}
          </p>
        </div>
      </div>

      <Card className="p-4">
        <h3 className="text-[13px] font-medium text-ink">{tr("默认模型")}</h3>
        <p className="mt-1 text-[11.5px] leading-5 text-ink-3">{tr("AI 对话与写作任务都使用这个模型；可随时切换。")}</p>
        {!hasAnyAvailableModel ? (
          <p className="mt-3 rounded-md border border-dashed border-line bg-surface-2/50 px-3 py-2.5 text-[11.5px] leading-5 text-ink-3">
            {tr("还没有可用的模型：请先在下方多平台模型档位或模型服务中添加并启用一个档位，并至少保留一个可用模型。")}
          </p>
        ) : (
          <>
            <div className="relative mt-3">
              <select
                aria-label={tr("默认模型")}
                value={currentDefault}
                onChange={(event) => void changeDefaultModel(event.target.value)}
                className="h-9 w-full cursor-pointer appearance-none rounded-md border border-line bg-surface px-3 pr-8 text-sm text-ink outline-none transition-colors duration-200 focus:border-accent/60 focus:ring-2 focus:ring-accent/10"
              >
                <option value="">{tr("未选择")}</option>
                {enabledGatewayProfiles.map((profile) => {
                  const modelList = profile.models && profile.models.length > 0 ? profile.models : [profile.model];
                  return (
                    <optgroup key={`gw:${profile.id}`} label={`${profile.name} (${profile.protocol})`}>
                      {modelList.map((mid) => (
                        <option key={mid} value={`gw:${profile.id}${MODEL_SEP}${mid}`}>
                          {mid}
                        </option>
                      ))}
                    </optgroup>
                  );
                })}
                {modelProviders.map((provider) => (
                  <optgroup key={provider.id} label={tr(provider.name)} disabled={!provider.enabled || provider.available === false}>
                    {provider.models.map((model) => (
                      <option key={model.id} value={`${provider.id}${MODEL_SEP}${model.id}`}>
                        {tr(model.label)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-3"
                aria-hidden
              />
            </div>
            <p className="mt-1.5 text-[10.5px] leading-5 text-ink-3">
              {activeGatewayProfile
                ? `${tr("当前：{provider} · {model}", { provider: activeGatewayProfile.name, model: activeGatewayProfile.model })}${
                    typeof currentContextWindow === "number" && currentContextWindow > 0
                      ? tr(" · 上下文约 {tokens}K tokens", { tokens: Math.round(currentContextWindow / 1000) })
                      : ""
                  }`
                : currentProvider && currentModel
                  ? `${tr("当前：{provider} · {model}", { provider: tr(currentProvider.name), model: currentModel.label })}${
                      typeof currentContextWindow === "number" && currentContextWindow > 0
                        ? tr(" · 上下文约 {tokens}K tokens", { tokens: Math.round(currentContextWindow / 1000) })
                        : ""
                    }`
                  : tr("选择一个模型后，AI 面板与所有写作任务都会使用它。")}
            </p>
          </>
        )}
      </Card>

      {/* 统一「模型服务」主面板：唯一新增入口 + 网关档位与历史服务记录同列表收纳 */}
      <Card className="space-y-3 p-3.5 text-[12px] text-ink" data-yf-providers-panel>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 font-medium text-ink">
              <Cpu className="size-4 text-accent" />
              <span>{tr("模型服务")}</span>
            </div>
            <p className="mt-0.5 hidden text-[11px] text-ink-3 md:block">
              {tr("多平台协议网关（5 协议）与历史服务记录统一列表管理，支持开关、编辑、删除与密钥掩码。")}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <IconButton
              label={tr("刷新模型列表")}
              size="sm"
              disabled={providersApi.loading || gatewayApi.loading}
              onClick={() => void Promise.all([providersApi.refresh(), gatewayApi.refresh()]).then(() => notifyDataChanged("providers"))}
            >
              <RefreshCw className={cn("size-3.5", (providersApi.loading || gatewayApi.loading) && "animate-spin")} />
            </IconButton>
            <Button size="sm" variant="secondary" onClick={() => gatewayRef.current?.openCreate()} icon={<Plus className="size-3.5" />}>
              {tr("新增模型档位")}
            </Button>
          </div>
        </div>

        <MultiProviderGatewayCard ref={gatewayRef} embedded />

        {providersApi.error ? (
          <div className="flex items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger/5 p-2.5">
            <p className="text-[12px] text-danger">{tr("模型服务加载失败：{error}", { error: providersApi.error })}</p>
            <Button variant="ghost" size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void providersApi.refresh()}>
              {tr("重试")}
            </Button>
          </div>
        ) : items.length === 0 ? null : (
          <div className="space-y-2">
            <div className="text-[11px] font-medium text-ink-2">{tr("历史服务记录")}</div>
          {[...items].sort((a, b) => Number(a.kind === "demo") - Number(b.kind === "demo")).map((provider) => {
            const result = testResults[provider.id];
            const balanceKey = `${provider.id}:${provider.baseUrl}`;
            const kindLabel = provider.kind === "demo" ? tr("离线演示模式") : providerKindLabel(provider.kind);
            return (
              <div key={provider.id} className={cn("rounded-md border border-line bg-surface-2/40 p-2.5", !provider.enabled && "opacity-60")}>
                <div className="flex items-start gap-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-surface-2 text-ink-3">
                    <Server className="size-4" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[13px] font-medium text-ink">{tr(provider.name)}</span>
                      {provider.name !== kindLabel ? (
                        <Badge tone="default">{kindLabel}</Badge>
                      ) : null}
                      <Badge tone="jade">{tr("{count} 个模型", { count: provider.models.length })}</Badge>
                      {result ? (
                        <Badge tone={result.ok ? "success" : "danger"}>
                          {result.ok ? tr("连接正常") : tr("连接失败")}
                        </Badge>
                      ) : null}
                    </div>
                    {provider.kind === "harness" ? (
                      provider.available === false && (
                        <p className="mt-1 text-[11px] text-warning">
                          {tr(provider.unavailableReason ?? "这条路由暂时不可用")}
                        </p>
                      )
                    ) : (
                      <p className="mt-1 truncate font-mono text-[10.5px] text-ink-3">
                        {provider.baseUrl || tr("本地演示 · 无需网络")}
                      </p>
                    )}
                    {provider.hasKey ? (
                      <p className="mt-0.5 inline-flex items-center gap-0.5 text-[10px] text-jade">
                        <KeyRound className="size-2.5" aria-hidden />
                        {provider.apiKeyMasked || tr("已配密钥")}
                      </p>
                    ) : null}
                    {provider.models.length > 0 ? (
                      <details className="mt-1.5 text-[11px] text-ink-3">
                      <summary className="cursor-pointer">{tr("模型列表")}</summary>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {provider.models.slice(0, 5).map((model) => (
                          <span key={model.id} className="rounded-sm bg-surface-2 px-1.5 py-0.5 text-[10px] text-ink-3">
                            {tr(model.label)}
                          </span>
                        ))}
                        {provider.models.length > 5 ? (
                          <span className="px-1 py-0.5 text-[10px] text-ink-3">+{provider.models.length - 5}</span>
                        ) : null}
                      </div>
                      </details>
                    ) : null}
                    {(()=>{const supported=providerShowsBalance(provider);
                      const value=balances[balanceKey];return supported?<div className="mt-2.5 space-y-1.5 text-[11px]">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                          <Button size="sm" variant="secondary" loading={balanceLoading[balanceKey]} onClick={()=>void queryBalance(provider)}>{value?tr("刷新余额"):tr("查询余额")}</Button>
                          {value?<span className="text-ink-2">
                            {value.isAvailable?tr("账户可用"):tr("余额不足")} · {value.balances.map(b=>`${b.currency} ${b.total}`).join(" / ")}
                          </span>:null}
                        </div>
                        {value?<>
                          <p className="text-ink-3">{value.balances.map(b=>tr("{currency} 充值 {toppedUp} · 赠送 {granted}", { currency: b.currency, toppedUp: b.toppedUp, granted: b.granted })).join(tr("；"))}</p>
                          <p className="text-ink-4">{tr("查询于 {time}", { time: new Date(value.fetchedAt).toLocaleString() })}{balanceErrors[balanceKey]?tr("（刷新失败，显示上次结果）"):""}</p>
                        </>:null}
                        {balanceErrors[balanceKey]?<p role="alert" className="text-danger">{balanceErrors[balanceKey]}</p>:null}
                      </div>:null;})()}
                    {result && !result.ok ? (
                      <p className="mt-1.5 flex items-center gap-1 text-[10.5px] text-danger">
                        <TriangleAlert className="size-3" aria-hidden />
                        {result.message}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Switch
                      checked={provider.enabled}
                      disabled={togglingId === provider.id}
                      onChange={(checked) => void toggle(provider, checked)}
                    />
                    {provider.kind !== "demo" ? (
                      <>
                        <IconButton
                          label={tr("测试连通性")}
                          size="sm"
                          disabled={testingId === provider.id || provider.available === false}
                          onClick={() => void test(provider)}
                        >
                          {testingId === provider.id ? <Spinner size="sm" /> : <Zap className="size-3.5" />}
                        </IconButton>
                        {provider.kind !== "harness" && (
                          <IconButton label={tr("编辑")} size="sm" onClick={() => openEdit(provider)}>
                            <Pencil className="size-3.5" />
                          </IconButton>
                        )}
                      </>
                    ) : null}
                    {provider.kind !== "harness" && (
                      <IconButton label={tr("删除")} size="sm" onClick={() => setRemoving(provider)}>
                        <Trash className="size-3.5" />
                      </IconButton>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          </div>
        )}

        {/* 桌面专属的环境变量折叠项：窄屏隐藏 */}
        <details className="hidden border-t border-line pt-2.5 text-[11px] text-ink-3 md:block">
          <summary className="cursor-pointer">{tr("环境变量配置")}</summary>
          <p className="mt-1">{tr("历史 DeepSeek 渠道仍兼容启动环境变量 DEEPSEEK_API_KEY；新档位请在上方统一新增弹窗中填写密钥。")}</p>
        </details>
      </Card>

      {/* 仅用于编辑历史模型服务记录；新增入口已收敛到多平台协议网关 */}
      <ProviderDialog
        open={dialogOpen}
        provider={editing}
        preset={null}
        onClose={closeDialog}
        onSaved={(provider) => void onSaved(provider)}
      />

      <ConfirmDialog
        open={removing !== null}
        title={tr("删除模型服务「{name}」", { name: removing?.name ?? "" })}
        description={tr("删除后，绑定到它的默认模型会失效，但不会影响已写好的章节。")}
        confirmText={tr("删除服务")}
        danger
        loading={deleting}
        onConfirm={() => void remove()}
        onClose={() => setRemoving(null)}
      />
    </div>
  );
}
