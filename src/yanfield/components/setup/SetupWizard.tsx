"use client";

/**
 * First-run wizard for the standalone / desktop app. The DSH plugin never
 * mounts it. Completion is stored in AppSettings so it survives port changes
 * and browser restarts.
 */
import * as React from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, Check, Cloud, Server, Sparkles, Zap } from "lucide-react";
import { Badge, Button, Input, Spinner, useToast } from "@/components/ui/kit";
import { apiGet, apiPatch, apiPost } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import { openSettingsDialog } from "@/components/settings/open";
import { yanfieldPortal } from "@/lib/ui/portal";
import { isStandaloneApp } from "@/lib/app-mode";
import type { AppSettings, ModelOption, ProviderConfig } from "@/lib/types";

type Source = "deepseek" | "local" | "demo";
type Step = "source" | "configure" | "finish";

interface ProbeResult {
  ok: boolean;
  streaming: boolean | null;
  tools: boolean | null;
  contextWindow?: number;
  message: string;
  capabilities?: { tools: boolean | null; streaming: boolean | null; checkedAt?: string };
}

const SOURCES: Array<{ id: Source; icon: React.ReactNode; title: string; description: string }> = [
  { id: "deepseek", icon: <Cloud className="size-5" aria-hidden />, title: "混合模型连接", description: "DeepSeek、Qwen 等官方 API 与 OpenAI 兼容本地服务，统一在多平台模型档位添加与管理。" },
  { id: "local", icon: <Server className="size-5" aria-hidden />, title: "本地推理服务", description: "连接 LM Studio、vLLM、llama.cpp 或任意 OpenAI 兼容接口。" },
  { id: "demo", icon: <Sparkles className="size-5" aria-hidden />, title: "离线演示", description: "无需 Key，先体验书架、编辑器和审阅流程。" },
];

export function SetupWizard({ onComplete }: { onComplete: () => void }) {
  const tr = useT();
  const { toast } = useToast();
  const [step, setStep] = React.useState<Step>("source");
  const [source, setSource] = React.useState<Source>("deepseek");
  const [baseUrl, setBaseUrl] = React.useState("https://api.deepseek.com");
  const [apiKey, setApiKey] = React.useState("");
  const [model, setModel] = React.useState("deepseek-chat");
  const [contextWindow, setContextWindow] = React.useState("32768");
  const [probe, setProbe] = React.useState<ProbeResult | null>(null);
  const [probing, setProbing] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");

  const choose = (next: Source) => {
    setProbe(null);
    setError("");
    if (next === "deepseek") {
      // 收敛：不再进入独立 DeepSeek 表单，直接打开设置里的多平台协议网关
      onComplete();
      openSettingsDialog("providers");
      return;
    }
    setSource(next);
    if (next === "local") {
      setBaseUrl("http://127.0.0.1:1234/v1");
      setModel("");
    }
    setStep("configure");
  };

  const runProbe = async () => {
    if (!model.trim()) {
      setError(tr("请填写模型 ID"));
      return;
    }
    setProbing(true);
    setError("");
    try {
      const result = await apiPost<ProbeResult>("/api/providers/probe", {
        kind: "deepseek",
        name: source === "local" ? tr("本地推理服务") : "DeepSeek",
        baseUrl,
        apiKey,
        model: model.trim(),
        models: [{ id: model.trim(), label: model.trim(), contextWindow: Number(contextWindow) || undefined }],
      });
      setProbe(result);
      if (!result.ok) setError(result.message);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("能力检测失败"));
    } finally {
      setProbing(false);
    }
  };

  const finish = async () => {
    setSaving(true);
    setError("");
    try {
      let provider: ProviderConfig | undefined;
      if (source !== "demo") {
        const models: ModelOption[] = [{
          id: model.trim(),
          label: model.trim(),
          contextWindow: Number(contextWindow) || undefined,
          ...(probe?.capabilities ? { capabilities: probe.capabilities } : {}),
        }];
        provider = await apiPost<ProviderConfig>("/api/providers", {
          name: source === "local" ? tr("本地推理服务") : "DeepSeek",
          kind: "deepseek",
          baseUrl,
          apiKey,
          models,
          enabled: true,
        });
      }
      if (source === "demo") {
        const list = await apiGet<{ items: ProviderConfig[] }>("/api/providers");
        provider = list.items.find((item) => item.kind === "demo" && item.enabled);
      }
      await apiPatch<AppSettings>("/api/settings", {
        standaloneSetupCompleted: true,
        ...(provider ? { models: { chat: { providerId: provider.id, model: provider.models[0]?.id ?? "" }, prose: { providerId: provider.id, model: provider.models[0]?.id ?? "" } } } : {}),
      });
      toast({ title: tr("设置完成"), tone: "success" });
      onComplete();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("保存失败，请稍后再试"));
    } finally {
      setSaving(false);
    }
  };

  const skip = async () => {
    setSaving(true);
    try {
      await apiPatch<AppSettings>("/api/settings", { standaloneSetupCompleted: true });
      onComplete();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("保存失败，请稍后再试"));
    } finally {
      setSaving(false);
    }
  };

  if (!isStandaloneApp()) return null;
  const target = yanfieldPortal() ?? document.body;
  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/45 p-3 backdrop-blur-[3px] sm:p-6" role="dialog" aria-modal="true" aria-label={tr("欢迎使用砚田")}>
      <div className="flex max-h-full w-full max-w-[720px] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl">
        <header className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
          <div>
            <p className="font-serif text-lg text-ink">{tr("欢迎使用砚田")}</p>
            <p className="mt-0.5 text-[11.5px] text-ink-3">{tr("三步完成本地写作台设置")}</p>
          </div>
          <button type="button" className="text-[12px] text-ink-3 hover:text-ink" onClick={() => void skip()} disabled={saving}>
            {tr("跳过，稍后配置")}
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-5 sm:p-6">
          {step === "source" ? (
            <div>
              <h2 className="font-serif text-xl text-ink">{tr("选择模型来源")}</h2>
              <p className="mt-1 text-[12px] leading-6 text-ink-3">{tr("书稿始终留在本机。只有你发起 AI 请求时，相关上下文才会发送到所选模型服务。")}</p>
              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                {SOURCES.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => choose(item.id)}
                    className="group rounded-xl border border-line bg-surface-2/50 p-4 text-left transition hover:border-accent/50 hover:bg-surface-2"
                  >
                    <span className="flex size-9 items-center justify-center rounded-lg bg-surface text-accent">{item.icon}</span>
                    <span className="mt-3 block text-[13px] font-medium text-ink">{tr(item.title)}</span>
                    <span className="mt-1 block text-[11px] leading-5 text-ink-3">{tr(item.description)}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {step === "configure" ? (
            <div>
              <h2 className="font-serif text-xl text-ink">{source === "demo" ? tr("离线演示模式") : source === "local" ? tr("连接本地推理服务") : tr("连接 DeepSeek")}</h2>
              {source === "demo" ? (
                <div className="mt-4 rounded-xl border border-line bg-surface-2/50 p-4 text-[12px] leading-6 text-ink-2">
                  {tr("演示模式使用内置示例文本，不会调用外部服务，也不能执行多步 AI 改稿。你可以随时在「设置 → 模型服务」切换真实模型。")}
                </div>
              ) : (
                <div className="mt-4 space-y-3.5">
                  {source === "local" ? (
                    <Input label={tr("接口地址")} value={baseUrl} onChange={(event) => { setBaseUrl(event.target.value); setProbe(null) }} placeholder="http://127.0.0.1:1234/v1" spellCheck={false} />
                  ) : (
                    <div className="rounded-md border border-line bg-surface-2/60 px-3 py-2 text-[11.5px] text-ink-3">{tr("官方接口")}：https://api.deepseek.com</div>
                  )}
                  <Input label={tr("API Key")} type="password" autoComplete="off" value={apiKey} onChange={(event) => { setApiKey(event.target.value); setProbe(null) }} placeholder={source === "local" ? tr("可选：本地服务通常不需要 Key") : "sk-…"} hint={source === "local" ? tr("本地服务通常留空即可；密钥只写入本机。") : tr("密钥只写入本机，不会上传到任何服务器。")} />
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Input label={tr("模型 ID")} value={model} onChange={(event) => { setModel(event.target.value); setProbe(null) }} placeholder={source === "local" ? "qwen2.5-7b-instruct" : "deepseek-chat"} spellCheck={false} />
                    <Input label={tr("上下文窗口（tokens）")} type="number" min={1024} max={2000000} value={contextWindow} onChange={(event) => setContextWindow(event.target.value)} />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="secondary" size="sm" icon={probing ? <Spinner size="sm" /> : <Zap className="size-3.5" />} loading={probing} onClick={() => void runProbe()}>
                      {tr("测试并检测能力")}
                    </Button>
                    {probe?.ok ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={probe.streaming === false ? "gold" : "jade"}>{probe.streaming === true ? tr("支持流式输出") : probe.streaming === false ? tr("仅支持非流式输出") : tr("流式能力未知")}</Badge>
                        <Badge tone={probe.tools === false ? "gold" : "jade"}>{probe.tools === true ? tr("支持原生工具调用") : probe.tools === false ? tr("不支持工具调用（将降级为单轮对话）") : tr("工具调用能力未知")}</Badge>
                      </div>
                    ) : null}
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {step === "finish" ? (
            <div className="py-6 text-center">
              <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-jade/10 text-jade"><Check className="size-7" aria-hidden /></span>
              <h2 className="mt-4 font-serif text-xl text-ink">{tr("模型已就绪")}</h2>
              <p className="mx-auto mt-2 max-w-[52ch] text-[12px] leading-6 text-ink-3">{tr("接下来可以新建作品开始写作。已有备份可在「设置 → 数据 → 导入备份」中恢复。")}</p>
            </div>
          ) : null}

          {error ? <p role="alert" className="mt-3 text-[12px] text-danger">{error}</p> : null}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-line px-5 py-4">
          <div className="text-[11px] text-ink-3">{step === "source" ? "1 / 2" : step === "configure" ? "2 / 2" : "✓"}</div>
          <div className="flex items-center gap-2">
            {step === "configure" ? (
              <Button variant="ghost" size="sm" icon={<ArrowLeft className="size-3.5" />} onClick={() => { setStep("source"); setError("") }}>{tr("上一步")}</Button>
            ) : null}
            {step === "configure" ? (
              source === "demo" ? (
                <Button variant="primary" size="sm" icon={<ArrowRight className="size-3.5" />} onClick={() => setStep("finish")}>{tr("完成设置")}</Button>
              ) : (
                <Button variant="primary" size="sm" loading={saving} onClick={() => void finish()}>{tr("保存并完成")}</Button>
              )
            ) : step === "finish" ? (
              <Button variant="primary" size="sm" onClick={() => void finish()}>{tr("开始写作")}</Button>
            ) : null}
          </div>
        </footer>
      </div>
    </div>,
    target,
  );
}
