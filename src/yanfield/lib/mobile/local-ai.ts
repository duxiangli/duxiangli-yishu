/**
 * 移动壳 local 态直连 AI runner：原生 fetch + OpenAI 兼容 chat/completions + SSE。
 *
 * - 不全局启用 CapacitorHttp（其缓冲响应会打断 SSE）；DeepSeek/DashScope 的 CORS 已实测放行；
 * - 复用 stream-protocol.parseSseLine 解析上游 SSE，再转成主仓 AiStreamEvent 客户端协议；
 * - 直连仅覆盖 openai_chat / ollama；其余协议返回明确 error 事件（绑定中枢后全协议可用）；
 * - 多阶段 Agent 编排不在本 runner 内，保持绑定中枢后可用；
 * - 密钥只从 local-store 的 profileKeys 读取，绝不进事件、日志或 URL。
 */
import { parseSseLine } from "@/lib/ai/stream-protocol";
import type { AiStreamEvent } from "@/lib/types";
import type { ModelProfile, ProviderTestResult } from "@/lib/ai/providers/types";
import type { Chapter } from "@/lib/types";
import { getLocalStore } from "./local-store";

export interface LocalChatRequest {
  novelId?: string | null;
  chapterId?: string | null;
  message: string;
  selection?: string | null;
  context?: string | null;
  feature?: string;
  profileId?: string | null;
  model?: string | null;
  signal?: AbortSignal;
}

interface ProfilesState {
  profiles: ModelProfile[];
  defaultProfileId: string | null;
  roleAssignments: Record<string, unknown>;
}

export async function resolveLocalProfile(override?: {
  profileId?: string | null;
  model?: string | null;
}): Promise<{ profile: ModelProfile; apiKey: string; model: string } | null> {
  const store = getLocalStore();
  const state = await store.get<ProfilesState>("profiles", "state");
  const enabled = (state?.profiles ?? []).filter((p) => p.enabled);
  const picked = override?.profileId
    ? enabled.find((p) => p.id === override.profileId)
    : (enabled.find((p) => p.id === state?.defaultProfileId) ?? enabled[0]);
  if (!picked) return null;
  const apiKey = (await store.get<string>("profileKeys", picked.id)) ?? "";
  return { profile: picked, apiKey, model: override?.model?.trim() || picked.model };
}

function completionsUrl(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`;
}

function modelsUrl(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return /\/models$/.test(base) ? base : `${base}/models`;
}

/** 本地直连模型目录结果：与中枢 /api/ai/providers/models 保持同一 source 契约。 */
export interface LocalModelCatalog {
  models: Array<{ id: string; label: string; created?: number }>;
  source: "live" | "fallback";
  upstream?: { status?: number; reason?: string };
}

/** 本地直连拉取模型列表（网关表单「获取模型列表」同契约，实时无缓存）。 */
export async function discoverLocalModels(input: {
  protocol: string;
  baseUrl: string;
  apiKey?: string;
  profileId?: string | null;
}): Promise<LocalModelCatalog> {
  if (input.protocol !== "openai_chat" && input.protocol !== "ollama") {
    throw new Error("本地直连模型列表暂支持 OpenAI 兼容协议，其余协议请绑定云端中枢");
  }
  let key = input.apiKey?.trim() ?? "";
  if (!key && input.profileId) key = (await getLocalStore().get<string>("profileKeys", input.profileId)) ?? "";
  const headers: Record<string, string> = {};
  if (key) headers.Authorization = `Bearer ${key}`;
  let res: Response;
  try {
    res = await fetch(modelsUrl(input.baseUrl), { headers, cache: "no-store" });
  } catch (error) {
    // 只回传状态与脱敏原因，绝不带出 Authorization 头内容
    return {
      models: [],
      source: "fallback",
      upstream: { reason: (error instanceof Error ? error.message : String(error)).slice(0, 200) },
    };
  }
  if (!res.ok) {
    return { models: [], source: "fallback", upstream: { status: res.status, reason: `模型列表请求失败（${res.status}）` } };
  }
  let data: { data?: Array<{ id?: string; created?: number }>; models?: Array<{ id?: string; created?: number }> };
  try {
    data = (await res.json()) as typeof data;
  } catch {
    return { models: [], source: "fallback", upstream: { status: res.status, reason: "上游返回的不是合法 JSON" } };
  }
  const list = data.data ?? data.models ?? [];
  const seen = new Set<string>();
  const models: LocalModelCatalog["models"] = [];
  for (const m of list) {
    const id = typeof m?.id === "string" ? m.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label: id, ...(typeof m.created === "number" ? { created: m.created } : {}) });
  }
  if (models.some((m) => typeof m.created === "number")) {
    models.sort((a, b) => Number(b.created ?? 0) - Number(a.created ?? 0) || a.id.localeCompare(b.id));
  }
  return { models, source: "live" };
}

/** 构造与中枢 /api/ai/chat 同协议的 SSE Response（consumeSse 可直接消费）。 */
export function localChatStreamResponse(req: LocalChatRequest): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: AiStreamEvent) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      };
      const finish = () => {
        try { controller.close(); } catch { /* 已关闭 */ }
      };
      const runId = `local-run-${Date.now().toString(36)}`;
      try {
        const resolved = await resolveLocalProfile({ profileId: req.profileId, model: req.model });
        if (!resolved) {
          emit({ type: "error", message: "本地离线模式尚未配置可用模型档位，请先在设置→模型服务新增档位", code: "LOCAL_NO_PROFILE" });
          return finish();
        }
        const { profile, apiKey, model } = resolved;
        if (profile.protocol !== "openai_chat" && profile.protocol !== "ollama") {
          emit({ type: "error", message: "本地直连暂支持 OpenAI 兼容协议；该档位协议请绑定云端中枢后使用", code: "LOCAL_PROTOCOL_UNSUPPORTED" });
          return finish();
        }
        emit({ type: "meta", runId, feature: "chat", provider: profile.name, model });
        const sections = await assembleLocalContextSections({ novelId: req.novelId, chapterId: req.chapterId, selection: req.selection });
        const contextText = sections.map((s) => `【${s.label}】\n${s.text}`).join("\n\n");
        const system = [
          "你是易书写作助手，回答简洁、贴合书稿语境。",
          contextText ? `书稿上下文：\n${contextText}` : "",
          typeof req.context === "string" && req.context.trim() ? `作者补充上下文：\n${req.context}` : "",
        ].filter(Boolean).join("\n\n");
        const wantStream = profile.capabilities?.streaming !== false;
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        const upstream = await fetch(completionsUrl(profile.baseUrl), {
          method: "POST",
          headers,
          signal: req.signal,
          body: JSON.stringify({
            model,
            stream: wantStream,
            temperature: profile.temperature ?? 0.7,
            max_tokens: profile.maxOutputTokens,
            messages: [
              { role: "system", content: system },
              { role: "user", content: req.message },
            ],
          }),
        });
        if (!upstream.ok) {
          let detail = "";
          try { detail = (await upstream.text()).slice(0, 200); } catch { /* ignore */ }
          emit({ type: "error", message: `AI 请求失败（${upstream.status}）${detail ? `：${detail}` : ""}`, code: "LOCAL_UPSTREAM_ERROR" });
          return finish();
        }
        let text = "";
        let usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null = null;
        const handleChunk = (payload: string) => {
          if (payload === "[DONE]") return;
          let parsed: {
            choices?: Array<{ delta?: { content?: string; reasoning_content?: string }; finish_reason?: string | null }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
          };
          try { parsed = JSON.parse(payload); } catch { return; }
          if (parsed.usage) usage = parsed.usage;
          const delta = parsed.choices?.[0]?.delta;
          if (delta?.reasoning_content) emit({ type: "reasoning", text: delta.reasoning_content });
          if (delta?.content) {
            text += delta.content;
            emit({ type: "delta", text: delta.content });
          }
        };
        if (wantStream && upstream.body) {
          const reader = upstream.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let idx: number;
            while ((idx = buffer.indexOf("\n")) >= 0) {
              const line = buffer.slice(0, idx);
              buffer = buffer.slice(idx + 1);
              const parsedLine = parseSseLine(line);
              if (parsedLine.kind === "data") handleChunk(parsedLine.payload);
            }
          }
          if (buffer.trim()) {
            const parsedLine = parseSseLine(buffer);
            if (parsedLine.kind === "data") handleChunk(parsedLine.payload);
          }
        } else {
          const data = (await upstream.json()) as {
            choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
          };
          usage = data.usage ?? null;
          const message = data.choices?.[0]?.message;
          if (message?.reasoning_content) emit({ type: "reasoning", text: message.reasoning_content });
          if (message?.content) {
            text = message.content;
            emit({ type: "delta", text });
          }
        }
        const completionTokens = usage?.completion_tokens ?? Math.max(1, Math.round(text.length / 4));
        const promptTokens = usage?.prompt_tokens ?? 0;
        emit({
          type: "done",
          usage: {
            promptTokens,
            completionTokens,
            totalTokens: usage?.total_tokens ?? promptTokens + completionTokens,
            latencyMs: 0,
            estimatedTokens: !usage,
          },
          finishReason: "stop",
        });
        finish();
      } catch (error) {
        const aborted = req.signal?.aborted;
        emit({
          type: "error",
          message: aborted ? "已取消" : `本地直连失败：${error instanceof Error ? error.message : String(error)}`,
          code: aborted ? "LOCAL_ABORTED" : "LOCAL_NETWORK_ERROR",
        });
        finish();
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
  });
}
export interface LocalContextSection {
  id: string;
  label: string;
  text: string;
  priority: number;
}

/** local 态上下文轻量装配：预览与直连 runner 共用同源，保证「所见即所发」。 */
export async function assembleLocalContextSections(input: {
  novelId?: string | null;
  chapterId?: string | null;
  selection?: string | null;
}): Promise<LocalContextSection[]> {
  const store = getLocalStore();
  const selection = (input.selection ?? "").trim();
  const chapterId = input.chapterId || null;
  const novelId = input.novelId || "";
  const candidates: LocalContextSection[] = [];
  if (selection) candidates.push({ id: "selection", label: "选中片段", text: selection, priority: 100 });
  const chapter = chapterId ? await store.get<Chapter>("chapters", chapterId) : null;
  if (chapter && chapter.content.trim()) candidates.push({ id: "chapter", label: "本章正文", text: chapter.content, priority: 90 });
  const blueprint = chapterId ? await store.get<Record<string, unknown>>("blueprints", chapterId) : null;
  if (blueprint) {
    const scenes = Array.isArray(blueprint.scenes) ? blueprint.scenes.map((s) => (typeof s === "string" ? s : String((s as { summary?: unknown })?.summary ?? ""))) : [];
    const bpText = [blueprint.goal, blueprint.conflict, ...scenes].filter((s): s is string => typeof s === "string" && Boolean(s.trim())).join("\n");
    if (bpText.trim()) candidates.push({ id: "chapter-blueprint", label: "本章章纲", text: bpText, priority: 95 });
  }
  if (chapter) {
    const prev = (await store.list<Chapter>("chapters"))
      .filter((c) => c.novelId === chapter.novelId && c.orderIndex < chapter.orderIndex && (c.summary ?? "").trim())
      .sort((a, b) => a.orderIndex - b.orderIndex)
      .slice(-6);
    if (prev.length) candidates.push({ id: "chapter-summaries", label: "前情摘要", text: prev.map((c) => `《${c.title}》：${c.summary}`).join("\n"), priority: 30 });
  }
  if (novelId) {
    const outline = await store.get<Record<string, unknown>>("outlines", `novel:${novelId}`);
    const olText = [outline?.premise, outline?.mainPlot].filter((s): s is string => typeof s === "string" && Boolean(s.trim())).join("\n");
    if (olText.trim()) candidates.push({ id: "novel-outline", label: "作品总纲", text: olText, priority: 50 });
  }
  return candidates.sort((a, b) => b.priority - a.priority);
}
/** local 态「测试连接」：OpenAI 兼容协议直连 max_tokens=1 测延迟；其余协议明确降级（绑定中枢后全协议）。 */
export async function testLocalProfile(profile: ModelProfile): Promise<ProviderTestResult> {
  const base: ProviderTestResult = {
    ok: false,
    latencyMs: 0,
    protocol: profile.protocol,
    model: profile.model,
    detectedCapabilities: {},
  };
  if (profile.protocol !== "openai_chat" && profile.protocol !== "ollama") {
    return { ...base, error: "本地离线模式仅支持 OpenAI 兼容协议直连测试，其余协议请绑定云端中枢" };
  }
  const apiKey = ((await getLocalStore().get<string>("profileKeys", profile.id)) ?? "").trim();
  const started = Date.now();
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await fetch(completionsUrl(profile.baseUrl), {
      method: "POST",
      headers,
      body: JSON.stringify({ model: profile.model, messages: [{ role: "user", content: "ping" }], max_tokens: 1, stream: false }),
      signal: AbortSignal.timeout(15000),
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) return { ...base, latencyMs, error: `测试请求失败（${res.status}）` };
    return { ...base, ok: true, latencyMs, detectedCapabilities: { streaming: true } };
  } catch (error) {
    return { ...base, latencyMs: Date.now() - started, error: error instanceof Error ? error.message : String(error) };
  }
}
