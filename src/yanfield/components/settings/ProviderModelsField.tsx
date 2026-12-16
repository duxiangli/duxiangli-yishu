"use client";

import { useState } from "react";
import { Download, Plus, Trash, X, Zap } from "lucide-react";
import { Badge, Button, IconButton, Input, Spinner, useToast } from "@/components/ui/kit";
import { apiPost } from "@/lib/client/api";
import { useT, type Translate } from "@/lib/i18n";
import type { ModelOption, ProviderKind } from "@/lib/types";
import { cn } from "@/lib/ui/cn";

export interface ProviderModelsFieldProps {
  models: ModelOption[]; onChange: (models: ModelOption[]) => void;
  kind: ProviderKind; baseUrl: string; apiKey: string; providerId: string | null;
}

interface ModelListAnswer { models: ModelOption[]; endpoint: string; count: number; }
interface ProbeAnswer {
  ok: boolean; streaming: boolean | null; tools: boolean | null; contextWindow?: number; message: string;
  capabilities?: { tools: boolean | null; streaming: boolean | null; checkedAt?: string };
  provider?: { models: ModelOption[] };
}

const LOOPBACK = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/|$)/i;
const OFFICIAL_HOST = /^https?:\/\/api\.deepseek\.com(?:\/|$)/i;

function splitIds(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[,，;\n\r]+/)) {
    const value = part.trim();
    if (value) out.push(value);
  }
  return out;
}

function ModelLine({ model, tr, onRemove }: { model: ModelOption; tr: Translate; onRemove: () => void }) {
  const windowK = typeof model.contextWindow === "number" && model.contextWindow > 0 ? `${Math.round(model.contextWindow / 1000)}K` : null;
  const capability = model.capabilities?.tools === true
    ? <Badge tone="jade">{tr("支持工具")}</Badge>
    : model.capabilities?.tools === false ? <Badge tone="gold">{tr("无工具")}</Badge> : null;
  return (
    <li className="items-center gap-2 px-2.5 py-1.5 flex">
      <span className="flex-1 truncate font-mono text-[11.5px] text-ink-2 min-w-0">{model.id}</span>
      {model.label && model.label !== model.id ? <span className="max-w-[45%] truncate text-[10.5px] text-ink-3 @min-[540px]/dialog:block hidden">{model.label}</span> : null}
      {model.thinking ? <span className="text-[10px] text-ink-3 shrink-0">{model.thinking.supported ? tr("支持思考") : tr("无思考")}</span> : null}
      {capability}
      {windowK ? <span className="rounded-sm bg-surface-2 px-1.5 py-0.5 text-[10px] text-ink-3 shrink-0">{windowK}</span> : null}
      <IconButton label={tr("删除模型 {id}", { id: model.id })} size="sm" onClick={onRemove}><Trash className="size-3.5" /></IconButton>
    </li>
  );
}

export function ProviderModelsField({ models, onChange, kind, baseUrl, apiKey, providerId }: ProviderModelsFieldProps) {
  const tr = useT();
  const { toast } = useToast();
  const [loadingList, setLoadingList] = useState(false);
  const [probing, setProbing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [capabilityNote, setCapabilityNote] = useState<string | null>(null);
  const [typed, setTyped] = useState("");

  const endpoint = baseUrl.trim();
  const local = LOOPBACK.test(endpoint);
  const deepseek = OFFICIAL_HOST.test(endpoint);
  const requiresSecret = !local && kind === "deepseek" && deepseek;
  const canFetch = endpoint.length > 0 && (!requiresSecret || apiKey.trim().length > 0 || providerId !== null);
  const canProbe = models.length > 0 && canFetch;

  const pullModels = async () => {
    setLoadingList(true); setFailure(null);
    try {
      const result = await apiPost<ModelListAnswer>("/api/providers/models", {
        providerId: providerId ?? undefined, kind, baseUrl: endpoint || undefined, apiKey: apiKey.trim() || undefined,
      });
      const seen = new Set<string>();
      const clean: ModelOption[] = [];
      for (const item of result.models) {
        if (!item.id || seen.has(item.id)) continue;
        seen.add(item.id); clean.push(item);
      }
      onChange(clean);
      toast({
        title: tr("已拉取模型列表"),
        description: tr("从 {endpoint} 拉取到 {count} 个模型", { endpoint: result.endpoint || tr("服务端"), count: result.count }),
        tone: "success",
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : tr("拉取模型列表失败");
      setFailure(message);
      toast({ title: tr("拉取失败"), description: message, tone: "error" });
    } finally {
      setLoadingList(false);
    }
  };

  const checkCapabilities = async () => {
    const first = models[0];
    if (!first) return;
    setProbing(true); setFailure(null); setCapabilityNote(null);
    try {
      const result = await apiPost<ProbeAnswer>("/api/providers/probe", {
        providerId: providerId ?? undefined, kind, name: providerId ? undefined : "模型服务",
        baseUrl: endpoint || undefined, apiKey: apiKey.trim() || undefined, model: first.id, models,
      });
      if (!result.ok) throw new Error(result.message);
      const next = result.provider?.models ?? models.map((item) => item.id === first.id ? {
        ...item,
        ...(result.contextWindow ? { contextWindow: result.contextWindow } : {}),
        ...(result.capabilities ? { capabilities: result.capabilities } : {}),
      } : item);
      onChange(next);
      const streaming = result.streaming === true ? tr("支持流式输出") : result.streaming === false ? tr("仅支持非流式输出") : tr("流式能力未知");
      const tools = result.tools === true ? tr("支持原生工具调用") : result.tools === false ? tr("不支持工具调用（将降级为单轮对话）") : tr("工具调用能力未知");
      const summary = `${streaming}；${tools}`;
      setCapabilityNote(summary);
      toast({ title: tr("能力检测完成"), description: summary, tone: "success" });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : tr("能力检测失败");
      setFailure(message);
      toast({ title: tr("能力检测失败"), description: message, tone: "error" });
    } finally {
      setProbing(false);
    }
  };

  const pushManual = (text?: string) => {
    const source = text ?? typed;
    const ids = splitIds(source);
    if (ids.length === 0) return;
    const existing = new Set(models.map((model) => model.id));
    const additions: ModelOption[] = [];
    for (const id of ids) {
      if (existing.has(id)) continue;
      existing.add(id);
      additions.push({ id, label: id });
    }
    if (additions.length === 0) {
      toast({ title: tr("模型均已在列表里"), description: ids[0], tone: "default" });
      setTyped("");
      return;
    }
    onChange([...models, ...additions]);
    setTyped("");
    if (additions.length > 1) toast({ title: tr("已批量添加 {count} 个模型", { count: additions.length }), tone: "success" });
  };

  return (
    <div className="w-full">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
        <div className="items-center gap-1.5 flex">
          <span className="font-medium text-ink-2 text-[13px]">{tr("模型列表")}</span>
          <Badge tone={models.length > 0 ? "jade" : "default"}>{tr("{count} 个", { count: models.length })}</Badge>
        </div>
        <div className="items-center gap-1.5 flex">
          {models.length > 0 ? <Button variant="ghost" size="sm" icon={<X className="size-3.5" />} onClick={() => onChange([])}>{tr("清空")}</Button> : null}
          <Button variant="secondary" size="sm" icon={loadingList ? <Spinner size="sm" /> : <Download className="size-3.5" />} loading={loadingList} disabled={!canFetch} onClick={() => void pullModels()}>{tr("拉取模型列表")}</Button>
          <Button variant="ghost" size="sm" icon={probing ? <Spinner size="sm" /> : <Zap className="size-3.5" />} loading={probing} disabled={!canProbe} onClick={() => void checkCapabilities()}>{tr("检测能力")}</Button>
        </div>
      </div>

      <div className="border border-line bg-surface-2/60 rounded-md">
        {models.length === 0 ? (
          <p className="py-3 text-[11.5px] leading-5 text-ink-3 px-3">{tr("还没有模型。点「拉取模型列表」从服务商获取，或在下方手动添加模型 id。")}</p>
        ) : (
          <ul className="overflow-y-auto scroll-thin divide-y divide-line max-h-44">
            {models.map((model) => (
              <ModelLine key={model.id} model={model} tr={tr} onRemove={() => onChange(models.filter((entry) => entry.id !== model.id))} />
            ))}
          </ul>
        )}
      </div>

      <div className="flex items-end gap-2 mt-2">
        <div className="flex-1 min-w-0">
          <Input
            aria-label={tr("手动添加模型")} value={typed} placeholder={tr("手动添加模型 id（支持逗号/换行批量粘贴），回车添加")}
            onChange={(event) => setTyped(event.target.value)}
            onPaste={(event) => {
              const pasted = event.clipboardData.getData("text");
              if (!pasted || !/[\r\n,，;]/.test(pasted)) return;
              event.preventDefault();
              const normalized = splitIds(pasted).join(", ");
              setTyped((current) => (current.trim() ? `${current.trim()}, ${normalized}` : normalized));
            }}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); pushManual(); } }}
          />
        </div>
        <Button variant="secondary" size="md" className="whitespace-nowrap shrink-0" icon={<Plus className="size-3.5" />} onClick={() => pushManual()} disabled={!typed.trim()}>{tr("添加")}</Button>
      </div>

      {!canFetch ? (
        <p className="text-[10.5px] leading-5 text-ink-3 mt-1.5">
          {!endpoint ? tr("请先填写接口地址（Base URL）后再拉取模型列表。") : tr("填写 API Key 后即可拉取模型列表；本地推理端点（localhost / 127.0.0.1）可直接无 Key 拉取。")}
        </p>
      ) : null}
      {capabilityNote ? <p className="text-[10.5px] leading-5 text-ink-3 mt-1.5">{capabilityNote}</p> : null}
      {failure ? <p className={cn("mt-1.5 text-[10.5px] leading-5 text-danger")}>{failure}</p> : null}
    </div>
  );
}
