"use client";

import * as React from "react";
import { ChevronDown, Pencil, Plus, RefreshCw, Server, Trash, TriangleAlert, Zap } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  IconButton,
  Skeleton,
  Spinner,
  Switch,
  useToast,
} from "@/components/ui/kit";
import { apiDelete, apiPatch, apiPost, notifyDataChanged, useApi, useDataChanged } from "@/lib/client/api";
import type { AiProfilesStatePublic } from "@/lib/ai/providers/types";
import { getProviderPreset } from "@/lib/defaults";
import type { AppSettings, ProviderConfig } from "@/lib/types";
import { providerShowsBalance, type ProviderBalance } from "@/lib/ai/balance";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import { MultiProviderGatewayCard } from "./MultiProviderGatewayCard";
import { ProviderDialog } from "./ProviderDialog";
import { providerKindLabel } from "./settings-utils";
import { isStandaloneApp } from "@/lib/app-mode";

export interface ProvidersSectionProps {
  settings: AppSettings | undefined;
  update: (patch: Partial<AppSettings>) => void;
}

interface ProviderListResponse {
  items: ProviderConfig[];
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
  const openCreate = () => {
    setEditing(null);
    setDialogOpen(true);
  };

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
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-serif text-lg text-ink">{tr("模型服务")}</h2>
          <p className="mt-1 max-w-[62ch] text-[12px] leading-6 text-ink-3">
            {isStandaloneApp()
              ? tr("添加 DeepSeek 官方 API Key，或把服务地址指向本地推理服务（OpenAI 兼容接口）。")
              : tr("自动读取 DSH 中配置的模型。你也可以添加 DeepSeek 官方 API Key。")}
          </p>
        </div>
        <Button variant="primary" size="sm" className="shrink-0" icon={<Plus className="size-3.5" />} onClick={() => openCreate()}>
          {isStandaloneApp() ? tr("添加模型服务") : tr("添加 DeepSeek")}
        </Button>
      </div>

      {(isStandaloneApp() || items.some(provider => provider.kind === "harness")) && (
        <div className="flex items-start justify-between gap-3">
          <p className="max-w-[72ch] text-[11px] leading-relaxed text-ink-3">
            {isStandaloneApp()
              ? tr("使用 LM Studio、vLLM、llama.cpp 或其他 OpenAI 兼容接口？添加模型服务时把地址填成本地服务（如 http://127.0.0.1:1234/v1），再填写模型 ID 与上下文窗口。")
              : tr("使用 LM Studio、vLLM、llama.cpp 或其他 OpenAI 兼容接口？在 DSH 的「设置 → 模型」添加自定义模型 API，协议选择「OpenAI Chat Completions」，再回到砚田刷新模型列表。")}
          </p>
          <Button size="sm" variant="secondary" className="shrink-0" icon={<RefreshCw className="size-3.5" />}
            loading={providersApi.loading} onClick={() => void providersApi.refresh().then(() => notifyDataChanged("providers"))}>
            {tr("刷新模型列表")}
          </Button>
        </div>
      )}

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

      {providersApi.loading && items.length === 0 ? (
        <div className="space-y-2">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : providersApi.error ? (
        <Card className="flex items-center justify-between gap-3 border-danger/30 bg-danger/5 p-3.5">
          <p className="text-[12px] text-danger">{tr("模型服务加载失败：{error}", { error: providersApi.error })}</p>
          <Button variant="ghost" size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void providersApi.refresh()}>
            {tr("重试")}
          </Button>
        </Card>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Server className="size-5" />}
          title={tr("还没有接入模型服务")}
          description={tr("先用内置的离线演示模式跑通流程，之后随时填入 DeepSeek 官方 API Key。")}
          action={
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => openCreate()}>
              {isStandaloneApp() ? tr("添加模型服务") : tr("添加 DeepSeek")}
            </Button>
          }
        />
      ) : (
        <div className="space-y-3">
          {[...items].sort((a, b) => Number(a.kind === "demo") - Number(b.kind === "demo")).map((provider) => {
            const result = testResults[provider.id];
            const balanceKey = `${provider.id}:${provider.baseUrl}`;
            const kindLabel = provider.kind === "demo" ? tr("离线演示模式") : providerKindLabel(provider.kind);
            return (
              <Card key={provider.id} className={cn("p-3.5", !provider.enabled && "opacity-60")}>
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
              </Card>
            );
          })}
        </div>
      )}

      <MultiProviderGatewayCard />

      <details className="text-[11px] text-ink-3">
        <summary className="cursor-pointer">{tr("环境变量配置")}</summary>
        <p className="mt-1">{tr("也可在启动环境设置")}{" "}<code>DEEPSEEK_API_KEY</code>{tr("。")}</p>
      </details>

      <ProviderDialog
        open={dialogOpen}
        provider={editing}
        preset={editing ? null : getProviderPreset("deepseek")}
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
