"use client";

import * as React from "react";
import { Check, Cpu, KeyRound, Plus, RefreshCw, ShieldCheck, Trash2, X, Zap } from "lucide-react";
import { apiDelete, apiGet, apiPatch, apiPost, notifyDataChanged } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import type {
  AiProfilesStatePublic,
  ModelCapabilities,
  ModelProfile,
  ModelProtocol,
  ModelTaskRole,
  ProviderModelInfo,
  ProviderPlanEndpoint,
  ProviderPreset,
  ProviderTestResult,
  ReasoningEffort,
  RoleAssignmentValue,
} from "@/lib/ai/providers/types";
import { cn } from "@/lib/ui/cn";
import { Button, Card, Switch, useToast } from "@/components/ui/kit";

interface GatewayApiResponse extends AiProfilesStatePublic {
  presets: ProviderPreset[];
}

const PROTOCOL_OPTIONS: Array<{ value: ModelProtocol; label: string }> = [
  { value: "openai_chat", label: "OpenAI Chat Completions" },
  { value: "openai_responses", label: "OpenAI Responses API" },
  { value: "anthropic", label: "Anthropic Messages" },
  { value: "gemini", label: "Google Gemini" },
  { value: "ollama", label: "Ollama (本地)" },
];

const TASK_ROLES: Array<{ role: ModelTaskRole; label: string }> = [
  { role: "writing", label: "正文写作" },
  { role: "extraction", label: "记忆提取 / Arc 归档" },
  { role: "rewrite", label: "局部改写" },
  { role: "audit", label: "逻辑审计 / 诊断" },
  { role: "utility", label: "热梗提炼" },
];

/** 下拉框取值编码：`profileId`（跟随档位当前模型）或 `profileId::model`（指定该套餐下的具体模型）。 */
function encodeRoleValue(profileId: string, model?: string | null): string {
  return model ? `${profileId}::${model}` : profileId;
}

function decodeRoleValue(value: string): string | { profileId: string; model: string } | null {
  if (!value) return null;
  const index = value.indexOf("::");
  if (index < 0) return value;
  return { profileId: value.slice(0, index), model: value.slice(index + 2) };
}

/** 旧配置只存 profileId 字符串；新版可存 { profileId, model }。 */
function currentRoleValue(assigned: RoleAssignmentValue | undefined): string {
  if (!assigned) return "";
  if (typeof assigned === "string") return assigned;
  return encodeRoleValue(assigned.profileId, assigned.model);
}

/**
 * A-1 多平台协议网关与任务分流管理卡片（收敛于设置 → 模型服务，零自动外网探测）。
 * embedded=true 时不渲染外层 Card 与标题/新增按钮：由 ProvidersSection 的统一「模型服务」主面板提供唯一新增入口。
 */
export interface GatewayCardHandle {
  openCreate: () => void;
}

export const MultiProviderGatewayCard = React.forwardRef<GatewayCardHandle, { embedded?: boolean }>(
  function MultiProviderGatewayCard({ embedded = false }, ref) {
  const tr = useT();
  const { toast } = useToast();
  const [state, setState] = React.useState<GatewayApiResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [testingId, setTestingId] = React.useState<string | null>(null);
  const [testResults, setTestResults] = React.useState<Record<string, ProviderTestResult>>({});
  const [loadingModelsId, setLoadingModelsId] = React.useState<string | null>(null);
  const [discoveredModels, setDiscoveredModels] = React.useState<Record<string, ProviderModelInfo[]>>({});

  // 新增/编辑表单态
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editingHasApiKey, setEditingHasApiKey] = React.useState(false);
  const [presetId, setPresetId] = React.useState("deepseek");
  const [endpointId, setEndpointId] = React.useState<string>("");
  const [name, setName] = React.useState("DeepSeek");
  const [protocol, setProtocol] = React.useState<ModelProtocol>("openai_chat");
  const [baseUrl, setBaseUrl] = React.useState("https://api.deepseek.com");
  const [model, setModel] = React.useState("deepseek-chat");
  const [selectedModels, setSelectedModels] = React.useState<string[]>(["deepseek-chat"]);
  const [formModels, setFormModels] = React.useState<ProviderModelInfo[]>([]);
  const [formModelsLoading, setFormModelsLoading] = React.useState(false);
  const [formModelsError, setFormModelsError] = React.useState<string | null>(null);
  /** live=上游实时拉取；fallback=上游不可用/不支持枚举，此时列表只是内置参考。 */
  const [formModelsSource, setFormModelsSource] = React.useState<"live" | "fallback" | null>(null);
  const [formModelsUpstream, setFormModelsUpstream] = React.useState<{ status?: number; reason?: string } | null>(null);
  const [formModelFilter, setFormModelFilter] = React.useState("");
  const formFetchSeqRef = React.useRef(0);
  const [contextWindow, setContextWindow] = React.useState(128000);
  const [maxOutputTokens, setMaxOutputTokens] = React.useState(8192);
  const [reasoningEffort, setReasoningEffort] = React.useState<ReasoningEffort>("off");
  const [capabilities, setCapabilities] = React.useState<ModelCapabilities>({
    streaming: true,
    structuredOutput: "json_object",
    promptCaching: "implicit_prefix",
    reasoning: true,
    vision: false,
  });
  const [allowLocalhost, setAllowLocalhost] = React.useState(false);
  const [apiKey, setApiKey] = React.useState("");
  const [clearApiKey, setClearApiKey] = React.useState(false);
  const [enabled, setEnabled] = React.useState(true);

  const loadState = React.useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiGet<GatewayApiResponse>("/api/ai/providers");
      setState(data);
    } catch (error) {
      toast({
        title: tr("加载多平台模型配置失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    } finally {
      setLoading(false);
    }
  }, [toast, tr]);

  React.useEffect(() => {
    void loadState();
  }, [loadState]);

  const applyEndpoint = (ep: ProviderPlanEndpoint) => {
    setEndpointId(ep.id);
    setProtocol(ep.protocol);
    setBaseUrl(ep.baseUrl);
    if (ep.defaultModel) {
      setModel(ep.defaultModel);
      setSelectedModels([ep.defaultModel]);
    }
    if (ep.protocol === "anthropic") {
      setCapabilities((prev) => ({ ...prev, promptCaching: "anthropic_ephemeral" }));
    }
    setFormModels([]);
    setFormModelsError(null);
  };

  const applyPreset = (p: ProviderPreset) => {
    setPresetId(p.id);
    setName(p.name);
    const firstEp = p.endpoints?.[0];
    setEndpointId(firstEp?.id ?? "");
    setProtocol(firstEp?.protocol ?? p.protocol);
    setBaseUrl(firstEp?.baseUrl ?? p.baseUrl);
    const nextModel = firstEp?.defaultModel ?? p.defaultModel;
    setModel(nextModel);
    setSelectedModels(nextModel ? [nextModel] : []);
    setContextWindow(p.contextWindow);
    setMaxOutputTokens(p.maxOutputTokens);
    setCapabilities({ ...p.capabilities });
    setAllowLocalhost(Boolean(p.allowLocalhost || p.protocol === "ollama"));
    setFormModels([]);
    setFormModelsError(null);
  };

  const openCreateForm = () => {
    setEditingId(null);
    setEditingHasApiKey(false);
    const firstPreset = state?.presets?.[0];
    if (firstPreset) applyPreset(firstPreset);
    setApiKey("");
    setClearApiKey(false);
    setReasoningEffort("off");
    setEnabled(true);
    setFormModels([]);
    setFormModelsError(null);
    setEditorOpen(true);
  };

  React.useImperativeHandle(ref, () => ({ openCreate: openCreateForm }));

  const openEditForm = (p: ModelProfile) => {
    setEditingId(p.id);
    setEditingHasApiKey(Boolean(p.hasApiKey));
    const matchedPreset = state?.presets?.find((item) => item.id === p.preset);
    const matchedEp = matchedPreset?.endpoints?.find(
      (ep) => ep.baseUrl.replace(/\/+$/, "") === p.baseUrl.replace(/\/+$/, "") && ep.protocol === p.protocol,
    );
    setPresetId(p.preset || "custom");
    setEndpointId(matchedEp?.id ?? "");
    setName(p.name);
    setProtocol(p.protocol);
    setBaseUrl(p.baseUrl);
    setModel(p.model);
    const pool = p.models && p.models.length > 0 ? p.models : [p.model];
    setSelectedModels(pool.includes(p.model) ? [...pool] : [p.model, ...pool]);
    setContextWindow(p.contextWindow);
    setMaxOutputTokens(p.maxOutputTokens);
    setReasoningEffort(p.reasoningEffort ?? "off");
    setCapabilities({ ...p.capabilities });
    setAllowLocalhost(Boolean(p.allowLocalhost || p.protocol === "ollama"));
    setApiKey("");
    setClearApiKey(false);
    setEnabled(p.enabled);
    setFormModels(discoveredModels[p.id] ?? []);
    setFormModelsError(null);
    setEditorOpen(true);
  };

  const addModelToPool = (rawId: string, makePrimary = true) => {
    const trimmed = rawId.trim();
    if (!trimmed) return;
    setSelectedModels((prev) => (prev.includes(trimmed) ? prev : [...prev, trimmed]));
    if (makePrimary) setModel(trimmed);
  };

  const toggleModelInPool = (rawId: string) => {
    const trimmed = rawId.trim();
    if (!trimmed) return;
    setSelectedModels((prev) => {
      if (prev.includes(trimmed)) {
        if (prev.length <= 1) return prev;
        const next = prev.filter((item) => item !== trimmed);
        if (model.trim() === trimmed) setModel(next[0]);
        return next;
      }
      if (!model.trim()) setModel(trimmed);
      return [...prev, trimmed];
    });
  };

  const fetchFormModels = React.useCallback(
    async (silent = false) => {
      const trimmedUrl = baseUrl.trim();
      if (!trimmedUrl) {
        if (!silent) toast({ title: tr("请先填写接口 Base URL"), tone: "error" });
        return;
      }
      const seq = formFetchSeqRef.current + 1;
      formFetchSeqRef.current = seq;
      setFormModelsLoading(true);
      setFormModelsError(null);
      try {
        const res = await apiPost<{
          models: ProviderModelInfo[];
          source?: "live" | "fallback";
          upstream?: { status?: number; reason?: string };
        }>("/api/ai/providers/models", {
          protocol,
          baseUrl: trimmedUrl,
          // 表单里尚未保存的 Key 必须原样透传，否则会因缺 Key 被上游 401 而误判为「不可枚举」
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          ...(editingId && !clearApiKey ? { profileId: editingId } : {}),
          allowLocalhost: protocol === "ollama" ? true : allowLocalhost,
        });
        if (formFetchSeqRef.current !== seq) return;
        const list = Array.isArray(res.models) ? res.models : [];
        const isFallback = res.source === "fallback";
        setFormModels(list);
        setFormModelsSource(res.source ?? (list.length > 0 ? "live" : "fallback"));
        setFormModelsUpstream(res.upstream ?? null);
        if (list.length > 0 && (!model.trim() || !list.some((m) => m.id === model.trim()))) {
          // 保留用户手工已填的自定义模型，仅在为空或仍为占位值时自动选第一个
          if (!model.trim() || model === "custom-model") {
            setModel(list[0].id);
            if (list[0].contextWindow) setContextWindow(list[0].contextWindow);
          }
        }
        if (!silent) {
          if (isFallback || list.length === 0) {
            // 绝不把回退/空结果说成「已拉取 N 个在线模型」
            toast({
              title: tr("在线拉取未成功"),
              description: tr("该套餐接口未返回模型列表（{status}）：{reason}。以下为内置参考模型，请直接输入最新模型 ID 加入。", {
                status: res.upstream?.status ?? "—",
                reason: res.upstream?.reason ?? tr("上游未返回模型列表"),
              }),
              tone: "error",
            });
          } else {
            toast({
              title: tr("已获取在线模型列表"),
              description: `${list.length}`,
              tone: "success",
            });
          }
        } else if (isFallback || list.length === 0) {
          setFormModelsError(
            tr("在线拉取未成功（{status}）：{reason}", {
              status: res.upstream?.status ?? "—",
              reason: res.upstream?.reason ?? tr("上游未返回模型列表"),
            }),
          );
        }
      } catch (error) {
        if (formFetchSeqRef.current !== seq) return;
        const msg = error instanceof Error ? error.message : String(error);
        setFormModelsSource("fallback");
        setFormModelsUpstream({ reason: msg });
        setFormModelsError(msg);
        if (!silent) {
          toast({
            title: tr("在线拉取未成功"),
            description: msg,
            tone: "error",
          });
        }
      } finally {
        if (formFetchSeqRef.current === seq) {
          setFormModelsLoading(false);
        }
      }
    },
    [allowLocalhost, apiKey, baseUrl, clearApiKey, editingId, model, protocol, toast, tr],
  );

  // 打开表单且具备凭证（已填 API Key / 已保存密钥 / 本地 Ollama）时自动防抖拉取最新模型列表
  React.useEffect(() => {
    if (!editorOpen) return;
    const trimmedUrl = baseUrl.trim();
    if (!trimmedUrl || !/^https?:\/\//i.test(trimmedUrl)) return;
    const hasCreds =
      protocol === "ollama" ||
      apiKey.trim().length >= 8 ||
      (Boolean(editingId) && editingHasApiKey && !clearApiKey);
    if (!hasCreds) return;
    const timer = window.setTimeout(() => {
      void fetchFormModels(true);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [editorOpen, protocol, baseUrl, apiKey, editingId, editingHasApiKey, clearApiKey, allowLocalhost, fetchFormModels]);

  const handleSaveProfile = async () => {
    if (!name.trim() || !baseUrl.trim() || !model.trim()) {
      toast({ title: tr("请填写名称、接口地址与模型 ID"), tone: "error" });
      return;
    }
    setSaving(true);
    try {
      const normalizedModels = Array.from(new Set([model.trim(), ...selectedModels.map((m) => m.trim())].filter(Boolean)));
      let next: GatewayApiResponse;
      if (editingId) {
        next = await apiPatch<GatewayApiResponse>("/api/ai/providers", {
          profile: {
            id: editingId,
            name: name.trim(),
            preset: presetId,
            protocol,
            baseUrl: baseUrl.trim(),
            model: model.trim(),
            models: normalizedModels,
            contextWindow,
            maxOutputTokens,
            reasoningEffort,
            capabilities,
            allowLocalhost: protocol === "ollama" ? true : allowLocalhost,
            enabled,
            ...(clearApiKey ? { clearApiKey: true } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          },
        });
      } else {
        next = await apiPost<GatewayApiResponse>("/api/ai/providers", {
          name: name.trim(),
          preset: presetId,
          protocol,
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          models: normalizedModels,
          contextWindow,
          maxOutputTokens,
          reasoningEffort,
          capabilities,
          allowLocalhost: protocol === "ollama" ? true : allowLocalhost,
          enabled,
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        });
      }
      setState(next);
      setEditorOpen(false);
      notifyDataChanged("providers");
      toast({ title: tr("多平台模型档位已保存"), tone: "success" });
    } catch (error) {
      toast({
        title: tr("保存模型档位失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProfile = async (profileId: string) => {
    try {
      const next = await apiDelete<GatewayApiResponse>(
        `/api/ai/providers?profileId=${encodeURIComponent(profileId)}`,
      );
      setState(next);
      notifyDataChanged("providers");
      toast({ title: tr("已删除模型档位"), tone: "default" });
    } catch (error) {
      toast({
        title: tr("删除模型档位失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    }
  };

  const handleToggleProfile = async (profileId: string, nextEnabled: boolean) => {
    try {
      const next = await apiPatch<GatewayApiResponse>("/api/ai/providers", {
        profile: { id: profileId, enabled: nextEnabled },
      });
      setState(next);
      notifyDataChanged("providers");
    } catch (error) {
      toast({
        title: tr("切换失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    }
  };

  const handleTest = async (profileId: string) => {
    if (testingId) return;
    setTestingId(profileId);
    try {
      const res = await apiPost<ProviderTestResult>("/api/ai/providers/test", { profileId });
      setTestResults((prev) => ({ ...prev, [profileId]: res }));
      toast({
        title: res.ok ? tr("连接正常") : tr("连接失败"),
        description: res.ok ? `${res.model} · ${res.latencyMs}ms` : res.error || tr("测试请求失败"),
        tone: res.ok ? "success" : "error",
      });
    } catch (error) {
      toast({
        title: tr("连接失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    } finally {
      setTestingId(null);
    }
  };

  const handleDiscoverModels = async (profileId: string) => {
    if (loadingModelsId) return;
    setLoadingModelsId(profileId);
    try {
      const res = await apiPost<{
        models: ProviderModelInfo[];
        source?: "live" | "fallback";
        upstream?: { status?: number; reason?: string };
      }>("/api/ai/providers/models", { profileId });
      const list = res.models ?? [];
      setDiscoveredModels((prev) => ({ ...prev, [profileId]: list }));
      const isFallback = res.source === "fallback";
      toast({
        title: isFallback ? tr("在线拉取未成功") : tr("已获取在线模型列表"),
        description: isFallback
          ? tr("在线拉取未成功（{status}）：{reason}", { status: res.upstream?.status ?? "—", reason: res.upstream?.reason ?? tr("上游未返回模型列表") })
          : `${list.length}`,
        tone: isFallback ? "error" : "success",
      });
    } catch (error) {
      toast({
        title: tr("获取模型列表失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    } finally {
      setLoadingModelsId(null);
    }
  };

  const handleAssignRole = async (role: ModelTaskRole, value: string) => {
    try {
      const next = await apiPatch<GatewayApiResponse>("/api/ai/providers", {
        roleAssignments: { [role]: decodeRoleValue(value) },
      });
      setState(next);
      notifyDataChanged("providers");
    } catch (error) {
      toast({
        title: tr("更新任务路由失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    }
  };

  const handleSetDefault = async (profileId: string) => {
    try {
      const next = await apiPatch<GatewayApiResponse>("/api/ai/providers", {
        defaultProfileId: profileId,
      });
      setState(next);
      notifyDataChanged("providers");
    } catch (error) {
      toast({
        title: tr("更新默认档位失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    }
  };

  const handleQuickSwitchModel = async (
    p: ModelProfile,
    nextModel: string,
    contextWindowOverride?: number,
  ) => {
    const trimmed = nextModel.trim();
    if (!trimmed) return;
    const pool = Array.from(new Set([...(p.models ?? [p.model]), trimmed]));
    try {
      const next = await apiPatch<GatewayApiResponse>("/api/ai/providers", {
        profile: {
          id: p.id,
          model: trimmed,
          models: pool,
          ...(contextWindowOverride ? { contextWindow: contextWindowOverride } : {}),
        },
      });
      setState(next);
      notifyDataChanged("providers");
      toast({ title: tr("已切换当前模型"), description: trimmed, tone: "success" });
    } catch (error) {
      toast({
        title: tr("切换模型失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    }
  };

  const profiles = state?.profiles ?? [];
  const presets = state?.presets ?? [];
  const activePreset = React.useMemo(
    () => presets.find((p) => p.id === presetId),
    [presets, presetId],
  );
  const activeEndpoint = React.useMemo(
    () => activePreset?.endpoints?.find((ep) => ep.id === endpointId),
    [activePreset, endpointId],
  );
  const modelDropdownOptions = React.useMemo<ProviderModelInfo[]>(() => {
    if (formModels.length > 0) return formModels;
    const curated = activeEndpoint?.recommendedModels ?? activePreset?.recommendedModels ?? [];
    return curated.map((id) => ({ id, label: id }));
  }, [activeEndpoint, activePreset, formModels]);

  /** 只有「上游实时返回且非空」才允许声称在线拉取成功。 */
  const formModelsOnline = formModelsSource === "live" && formModels.length > 0;
  const visibleModelOptions = React.useMemo<ProviderModelInfo[]>(() => {
    const q = formModelFilter.trim().toLowerCase();
    if (!q) return modelDropdownOptions;
    return modelDropdownOptions.filter((m) => m.id.toLowerCase().includes(q) || (m.label ?? "").toLowerCase().includes(q));
  }, [modelDropdownOptions, formModelFilter]);

  // 切换预设/接口版本时清掉旧的在线结果标记，避免把上一家的列表当成这一家的
  React.useEffect(() => {
    setFormModelsSource(null);
    setFormModelsUpstream(null);
    setFormModelFilter("");
  }, [presetId, endpointId]);

  const content = (
    <>
      {/* 新增 / 编辑表单 */}
      {editorOpen ? (
        <div className="space-y-2.5 rounded-md border border-line bg-surface-2/50 p-3">
          <div className="flex flex-wrap gap-1">
            {presets.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p)}
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[10.5px] transition-colors",
                  presetId === p.id
                    ? "border-accent bg-accent-soft font-medium text-accent"
                    : "border-line bg-surface text-ink-2 hover:border-ink-3",
                )}
              >
                {p.name}
              </button>
            ))}
          </div>

          {presetId === "custom" ? (
            <p className="text-[10.5px] leading-relaxed text-ink-3">
              {tr("LM Studio / vLLM / llama.cpp 等本地推理：协议选 OpenAI Chat Completions，接口地址填本地服务（如 http://127.0.0.1:1234/v1），再填写模型 ID 与上下文窗口，并勾选「允许本机回环地址」。")}
            </p>
          ) : null}

          {activePreset?.endpoints && activePreset.endpoints.length > 0 ? (
            <div className="space-y-1">
              <span className="text-[11px] text-ink-2">{tr("模型套餐 / 接口版本")}</span>
              <select
                value={endpointId}
                onChange={(e) => {
                  const ep = activePreset.endpoints?.find((item) => item.id === e.target.value);
                  if (ep) applyEndpoint(ep);
                }}
                className="w-full rounded border border-line bg-surface px-2 py-1 text-[11.5px] text-ink"
              >
                {activePreset.endpoints.map((ep) => (
                  <option key={ep.id} value={ep.id}>
                    {tr(ep.label)}
                  </option>
                ))}
              </select>
              {activeEndpoint?.note ? (
                <p className="text-[10.5px] text-ink-3">{tr(activeEndpoint.note)}</p>
              ) : null}
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="text-[11px] text-ink-2">{tr("档位名称")}</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded border border-line bg-surface px-2 py-1 text-[11.5px] text-ink"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-ink-2">{tr("协议格式")}</span>
              <select
                value={protocol}
                onChange={(e) => {
                  const nextProto = e.target.value as ModelProtocol;
                  setProtocol(nextProto);
                  if (nextProto === "ollama") setAllowLocalhost(true);
                }}
                className="w-full rounded border border-line bg-surface px-2 py-1 text-[11.5px] text-ink"
              >
                {PROTOCOL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 sm:col-span-2">
              <span className="text-[11px] text-ink-2">{tr("接口 Base URL")}</span>
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                className="w-full rounded border border-line bg-surface px-2 py-1 font-mono text-[11px] text-ink"
              />
            </label>
            <div className="space-y-1.5 sm:col-span-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-ink-2">{tr("模型 ID（支持套餐内多选）")}</span>
                <button
                  type="button"
                  disabled={formModelsLoading}
                  onClick={() => void fetchFormModels(false)}
                  className="inline-flex items-center gap-1 text-[10.5px] text-accent hover:underline disabled:opacity-50"
                >
                  <RefreshCw className={cn("size-3", formModelsLoading && "animate-spin")} />
                  <span>{formModelsLoading ? tr("拉取中…") : tr("拉取最新模型")}</span>
                </button>
              </div>
              {modelDropdownOptions.length > 8 ? (
                <input
                  type="text"
                  value={formModelFilter}
                  onChange={(e) => setFormModelFilter(e.target.value)}
                  placeholder={tr("在 {count} 个模型中快速过滤…", { count: modelDropdownOptions.length })}
                  className="w-full rounded border border-line bg-surface px-2 py-1 text-[11px] text-ink"
                />
              ) : null}
              {modelDropdownOptions.length > 0 ? (
                <select
                  aria-label={tr("选择可用模型")}
                  value={modelDropdownOptions.some((m) => m.id === model) ? model : ""}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    if (!nextId) return;
                    addModelToPool(nextId, true);
                    const found = modelDropdownOptions.find((m) => m.id === nextId);
                    if (found?.contextWindow) setContextWindow(found.contextWindow);
                  }}
                  className="w-full rounded border border-line bg-surface px-2 py-1 font-mono text-[11px] text-ink"
                >
                  <option value="">
                    {formModelsOnline
                      ? tr("已拉取 {count} 个在线模型，点击加入并选用…", { count: formModels.length })
                      : tr("内置参考模型（在线拉取未成功，请直接输入最新模型 ID）")}
                  </option>
                  {visibleModelOptions.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label && m.label !== m.id ? m.label : m.id}
                    </option>
                  ))}
                </select>
              ) : null}
              {formModelsSource === "fallback" ? (
                <p className="text-[10.5px] leading-relaxed text-danger">
                  {tr("在线拉取未成功（{status}）：{reason}。该套餐接口可能不支持自动枚举，以下为内置参考模型，请直接输入最新模型 ID 加入。", {
                    status: formModelsUpstream?.status ?? "—",
                    reason: formModelsUpstream?.reason ?? tr("上游未返回模型列表"),
                  })}
                </p>
              ) : null}
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addModelToPool(model, true);
                    }
                  }}
                  placeholder={tr("可直接从上方选择，或手动输入模型 ID")}
                  className="min-w-0 flex-1 rounded border border-line bg-surface px-2 py-1 font-mono text-[11px] text-ink"
                />
                <button
                  type="button"
                  onClick={() => addModelToPool(model, true)}
                  className="shrink-0 rounded border border-line bg-surface px-2 py-1 text-[11px] text-ink-2 hover:border-accent/40 hover:text-accent"
                >
                  {tr("加入列表")}
                </button>
              </div>
              {selectedModels.length > 0 ? (
                <div className="space-y-1">
                  <span className="text-[10.5px] text-ink-3">{tr("已加入该套餐的模型（点击设为主模型）")}</span>
                  <div className="flex flex-wrap gap-1">
                    {selectedModels.map((id) => {
                      const active = model.trim() === id;
                      return (
                        <span
                          key={id}
                          className={cn(
                            "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px]",
                            active
                              ? "border-accent bg-accent-soft font-medium text-accent"
                              : "border-line bg-surface text-ink-2",
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => setModel(id)}
                            className="hover:underline"
                          >
                            {id}
                          </button>
                          {selectedModels.length > 1 ? (
                            <button
                              type="button"
                              aria-label={tr("移除模型")}
                              onClick={() => toggleModelInPool(id)}
                              className="text-ink-3 hover:text-danger"
                            >
                              <X className="size-2.5" />
                            </button>
                          ) : null}
                        </span>
                      );
                    })}
                  </div>
                </div>
              ) : null}
              {formModels.length > 1 ? (
                <div className="space-y-1">
                  <span className="text-[10.5px] text-ink-3">{tr("在线可用模型（点击快速勾选加入或取消）")}</span>
                  <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto rounded border border-line/70 bg-surface/60 p-1.5">
                    {formModels.slice(0, 30).map((m) => {
                      const checked = selectedModels.includes(m.id);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => toggleModelInPool(m.id)}
                          className={cn(
                            "rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors",
                            checked
                              ? "border-accent bg-accent-soft text-accent"
                              : "border-line bg-surface text-ink-2 hover:border-ink-3",
                          )}
                        >
                          {checked ? "✓ " : "+ "}
                          {m.id}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
              {formModelsError ? (
                <p className="truncate text-[10px] text-danger" title={formModelsError}>
                  {formModelsError}
                </p>
              ) : null}
            </div>
            <label className="space-y-1">
              <span className="text-[11px] text-ink-2">{tr("思考模式强度")}</span>
              <select
                value={reasoningEffort}
                onChange={(e) => setReasoningEffort(e.target.value as ReasoningEffort)}
                className="w-full rounded border border-line bg-surface px-2 py-1 text-[11.5px] text-ink"
              >
                <option value="off">{tr("关闭")}</option>
                <option value="low">{tr("低")}</option>
                <option value="medium">{tr("中")}</option>
                <option value="high">{tr("高")}</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-ink-2">{tr("上下文窗口")}</span>
              <input
                type="number"
                value={contextWindow}
                onChange={(e) => setContextWindow(Number(e.target.value) || 64000)}
                className="w-full rounded border border-line bg-surface px-2 py-1 text-[11.5px] text-ink"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-ink-2">{tr("最大输出 Tokens")}</span>
              <input
                type="number"
                value={maxOutputTokens}
                onChange={(e) => setMaxOutputTokens(Number(e.target.value) || 4096)}
                className="w-full rounded border border-line bg-surface px-2 py-1 text-[11.5px] text-ink"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-ink-2">{tr("结构化输出模式")}</span>
              <select
                value={capabilities.structuredOutput}
                onChange={(e) =>
                  setCapabilities((prev) => ({
                    ...prev,
                    structuredOutput: e.target.value as ModelCapabilities["structuredOutput"],
                  }))
                }
                className="w-full rounded border border-line bg-surface px-2 py-1 text-[11.5px] text-ink"
              >
                <option value="json_schema">json_schema</option>
                <option value="json_object">json_object</option>
                <option value="prompt_only">prompt_only</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-ink-2">{tr("前缀缓存模式")}</span>
              <select
                value={capabilities.promptCaching}
                onChange={(e) =>
                  setCapabilities((prev) => ({
                    ...prev,
                    promptCaching: e.target.value as ModelCapabilities["promptCaching"],
                  }))
                }
                className="w-full rounded border border-line bg-surface px-2 py-1 text-[11.5px] text-ink"
              >
                <option value="none">none</option>
                <option value="implicit_prefix">implicit_prefix</option>
                <option value="anthropic_ephemeral">anthropic_ephemeral</option>
              </select>
            </label>
            <div className="space-y-1 sm:col-span-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-ink-2">{tr("API Key（安全隔离存储）")}</span>
                {editingId ? (
                  <button
                    type="button"
                    onClick={() => {
                      setClearApiKey(true);
                      setApiKey("");
                    }}
                    className="text-[10.5px] text-danger hover:underline"
                  >
                    {tr("清除已保存密钥")}
                  </button>
                ) : null}
              </div>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  setClearApiKey(false);
                }}
                placeholder={editingId ? tr("留空表示保留原密钥") : tr("本地 Ollama 可留空")}
                className="w-full rounded border border-line bg-surface px-2 py-1 text-[11.5px] text-ink"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-ink-2">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={capabilities.reasoning}
                onChange={(e) => setCapabilities((p) => ({ ...p, reasoning: e.target.checked }))}
              />
              <span>{tr("支持推理思考流")}</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={protocol === "ollama" || allowLocalhost}
                disabled={protocol === "ollama"}
                onChange={(e) => setAllowLocalhost(e.target.checked)}
              />
              <span>{tr("允许本机回环地址")}</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
              <span>{tr("启用该档位")}</span>
            </label>
          </div>

          <div className="flex items-center justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setEditorOpen(false)}>
              {tr("取消")}
            </Button>
            <Button size="sm" variant="primary" disabled={saving} onClick={() => void handleSaveProfile()}>
              {tr("保存档位")}
            </Button>
          </div>
        </div>
      ) : null}

      {/* 已配置档位列表 */}
      {loading ? (
        <div className="py-2 text-[11px] text-ink-3">{tr("正在读取模型档位…")}</div>
      ) : profiles.length === 0 ? (
        <div className="rounded border border-dashed border-line px-3 py-2 text-[11px] text-ink-3">
          {tr("尚未配置多平台档位，可点击上方「新增模型档位」快速接入。")}
        </div>
      ) : (
        <div className="space-y-2">
          {profiles.map((p) => {
            const isDefault = state?.defaultProfileId === p.id;
            const testRes = testResults[p.id];
            const foundModels = discoveredModels[p.id];
            return (
              <div
                key={p.id}
                className={cn("flex flex-col gap-1.5 rounded-md border border-line bg-surface-2/40 p-2.5", !p.enabled && "opacity-60")}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="font-medium text-ink">{p.name}</span>
                    <span className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink-2">
                      {p.protocol}
                    </span>
                    <span className="truncate font-mono text-[10.5px] text-ink-3">{p.model}</span>
                    {p.hasApiKey ? (
                      <span className="inline-flex items-center gap-0.5 text-[10px] text-jade">
                        <KeyRound className="size-2.5" />
                        {p.apiKeyMasked || tr("已配密钥")}
                      </span>
                    ) : null}
                    {isDefault ? (
                      <span className="inline-flex items-center gap-0.5 rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent">
                        <Check className="size-2.5" />
                        {tr("默认主模型")}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    <Switch
                      checked={p.enabled}
                      aria-label={tr("启用该档位")}
                      onChange={(checked) => void handleToggleProfile(p.id, checked)}
                    />
                    {!isDefault ? (
                      <button
                        type="button"
                        onClick={() => void handleSetDefault(p.id)}
                        className="rounded border border-line bg-surface px-1.5 py-0.5 text-[10.5px] text-ink-2 hover:border-accent/40 hover:text-accent"
                      >
                        {tr("设为默认")}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={testingId === p.id}
                      onClick={() => void handleTest(p.id)}
                      className="inline-flex items-center gap-1 rounded border border-line bg-surface px-1.5 py-0.5 text-[10.5px] text-ink-2 hover:border-accent/40 hover:text-accent disabled:opacity-50"
                    >
                      <Zap className="size-3" />
                      {tr("测试连接")}
                    </button>
                    <button
                      type="button"
                      disabled={loadingModelsId === p.id}
                      onClick={() => void handleDiscoverModels(p.id)}
                      className="inline-flex items-center gap-1 rounded border border-line bg-surface px-1.5 py-0.5 text-[10.5px] text-ink-2 hover:border-accent/40 hover:text-accent disabled:opacity-50"
                    >
                      <RefreshCw className={cn("size-3", loadingModelsId === p.id && "animate-spin")} />
                      {tr("获取模型列表")}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditForm(p)}
                      className="rounded border border-line bg-surface px-1.5 py-0.5 text-[10.5px] text-ink-2 hover:border-accent/40 hover:text-accent"
                    >
                      {tr("编辑")}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteProfile(p.id)}
                      aria-label={tr("删除模型档位")}
                      className="inline-flex size-6 items-center justify-center rounded border border-line bg-surface text-ink-3 hover:border-danger/40 hover:text-danger"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                </div>

                {testRes ? (
                  <div
                    className={cn(
                      "flex items-center gap-1.5 text-[10.5px]",
                      testRes.ok ? "text-jade" : "text-danger",
                    )}
                  >
                    <ShieldCheck className="size-3 shrink-0" />
                    <span className="break-all">
                      {testRes.ok
                        ? `${tr("连通")} · ${testRes.latencyMs}ms`
                        : testRes.error || tr("连接失败")}
                    </span>
                  </div>
                ) : null}

                {p.models && p.models.length > 1 ? (
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    <span className="text-[10px] text-ink-3">{tr("套餐模型：")}</span>
                    {p.models.map((mid) => {
                      const active = p.model === mid;
                      return (
                        <button
                          key={mid}
                          type="button"
                          onClick={() => {
                            if (!active) void handleQuickSwitchModel(p, mid);
                          }}
                          className={cn(
                            "rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors",
                            active
                              ? "border-accent bg-accent-soft font-medium text-accent"
                              : "border-line bg-surface text-ink-2 hover:border-accent/40 hover:text-accent",
                          )}
                        >
                          {mid}
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {foundModels && foundModels.length > 0 ? (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {foundModels.slice(0, 16).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => void handleQuickSwitchModel(p, m.id, m.contextWindow)}
                        className={cn(
                          "rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors",
                          p.model === m.id
                            ? "border-accent bg-accent-soft font-medium text-accent"
                            : "border-line bg-surface text-ink-2 hover:border-accent hover:text-accent",
                        )}
                      >
                        {m.id}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {/* 按任务分流路由 */}
      {profiles.length > 0 ? (
        <div className="space-y-1.5 border-t border-line pt-2.5">
          <div className="text-[11px] font-medium text-ink-2">{tr("按任务分流路由")}</div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {TASK_ROLES.map(({ role, label }) => (
              <label key={role} className="flex items-center justify-between gap-2 text-[11px]">
                <span className="shrink-0 text-ink-3">{tr(label)}</span>
                <select
                  value={currentRoleValue(state?.roleAssignments?.[role])}
                  onChange={(e) => void handleAssignRole(role, e.target.value)}
                  className="min-w-0 flex-1 rounded border border-line bg-surface px-2 py-1 text-[11px] text-ink"
                >
                  <option value="">{tr("跟随默认主模型")}</option>
                  {profiles
                    .filter((p) => p.enabled)
                    .map((p) => (
                      <optgroup key={p.id} label={p.name}>
                        <option value={p.id}>
                          {p.name} / {p.model}
                        </option>
                        {(p.models ?? [])
                          .filter((m) => m !== p.model)
                          .map((m) => (
                            <option key={`${p.id}::${m}`} value={encodeRoleValue(p.id, m)}>
                              {p.name} / {m}
                            </option>
                          ))}
                      </optgroup>
                    ))}
                </select>
              </label>
            ))}
          </div>
          <p className="text-[10.5px] text-ink-4">
            {tr("可给同一服务商下的不同套餐模型分别指派任务；写作助手底部手动选择的模型优先于分流路由。")}
          </p>
        </div>
      ) : null}
    </>
  );

  if (embedded) {
    return <div className="space-y-3 text-[12px] text-ink">{content}</div>;
  }
  return (
    <Card className="space-y-3 p-3.5 text-[12px] text-ink">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 font-medium text-ink">
            <Cpu className="size-4 text-accent" />
            <span>{tr("多平台协议网关（5 协议）")}</span>
          </div>
          <p className="mt-0.5 text-[11px] text-ink-3">
            {tr("支持 OpenAI Chat / Responses、Anthropic、Gemini 与本地 Ollama，按任务分流写作与记忆提取。")}
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={openCreateForm} icon={<Plus className="size-3.5" />}>
          {tr("新增模型档位")}
        </Button>
      </div>
      {content}
    </Card>
  );
});
