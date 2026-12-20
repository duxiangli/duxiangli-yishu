/**
 * 移动壳 local 态 API 适配器：在 hubFetch 出口拦截，返回与中枢同契约的合成 Response。
 *
 * - 主存储 yanfield-local IndexedDB（local-store.ts），临时 ID 前缀 local-，idmap 记录映射；
 * - 字数口径复用纯函数 countWords；正文净化复用 lib/import/html，与服务端一致；
 * - 设置默认值复用 DEFAULT_APP_SETTINGS，保证 useSettingsEditor 全字段 parity；
 * - 混合模型档位网关 /api/ai/providers 全契约（GET/POST/PATCH/DELETE/models），密钥本地掩码；
 * - 纯服务端副作用域（锁/存证/记忆/归档/编排等）读返回空契约、写返回明确 400，UI 侧隐藏入口；
 * - 零后端改动：不 import 任何 lib/repo、lib/ai/providers/store、app/api 服务端模块。
 */
import { nanoid } from "nanoid";
import { countWords, estimateTokens } from "@/lib/ui/cn";
import { DEFAULT_APP_SETTINGS } from "@/lib/types";
import type { AppSettings, ContextConfig, Novel, Volume, Chapter } from "@/lib/types";
import { unifyModelSettings } from "@/lib/model-settings";
import { applyGoldenSnippetsOperation, decodeGoldenSnippetsOperation, parseGoldenSnippetsArray } from "@/lib/golden-snippets";
import { BUILTIN_PROVIDER_PRESETS } from "@/lib/ai/providers/presets";
import type { ModelProfile, ModelProtocol, RoleAssignments } from "@/lib/ai/providers/types";
import { getLocalStore } from "./local-store";
import { assembleLocalContextSections, discoverLocalModels, localChatStreamResponse, testLocalProfile } from "./local-ai";

class LocalApiError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const nowIso = () => new Date().toISOString();
const localId = () => `local-${nanoid(12)}`;
const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });


interface ProfilesState {
  profiles: ModelProfile[];
  defaultProfileId: string | null;
  roleAssignments: RoleAssignments;
}

async function readProfiles(): Promise<ProfilesState> {
  return (
    (await getLocalStore().get<ProfilesState>("profiles", "state")) ?? {
      profiles: [],
      defaultProfileId: null,
      roleAssignments: {},
    }
  );
}
async function writeProfiles(state: ProfilesState): Promise<void> {
  await getLocalStore().put("profiles", "state", state);
}
async function publicProfiles(state: ProfilesState): Promise<ModelProfile[]> {
  const out: ModelProfile[] = [];
  for (const p of state.profiles) {
    const key = await getLocalStore().get<string>("profileKeys", p.id);
    const trimmedKey = (key ?? "").trim();
    const copy: ModelProfile = {
      ...p,
      hasApiKey: Boolean(trimmedKey),
      apiKeyMasked: trimmedKey ? (trimmedKey.length <= 12 ? "****" : trimmedKey.slice(0, 3) + "****" + trimmedKey.slice(-4)) : "",
    };
    delete (copy as { apiKey?: string }).apiKey;
    out.push(copy);
  }
  return out;
}
async function gatewayPayload(state: ProfilesState) {
  return { profiles: await publicProfiles(state), defaultProfileId: state.defaultProfileId, roleAssignments: state.roleAssignments, presets: BUILTIN_PROVIDER_PRESETS };
}

function materializeSettings(stored: Partial<AppSettings> | null | undefined): AppSettings {
  const source = stored ?? {};
  const merged: AppSettings = {
    ...DEFAULT_APP_SETTINGS,
    ...source,
    defaultContext: { ...DEFAULT_APP_SETTINGS.defaultContext, ...(source.defaultContext ?? {}) },
    models: unifyModelSettings(source.models ?? DEFAULT_APP_SETTINGS.models),
    aiPricing: { ...DEFAULT_APP_SETTINGS.aiPricing, ...(source.aiPricing ?? {}) },
    rag: { ...DEFAULT_APP_SETTINGS.rag, ...(source.rag ?? {}) },
    styleDna: { ...DEFAULT_APP_SETTINGS.styleDna, ...(source.styleDna ?? {}) },
    memes: { ...DEFAULT_APP_SETTINGS.memes, ...(source.memes ?? {}) },
    goldenSnippets: Array.isArray(source.goldenSnippets) ? source.goldenSnippets : [],
  };
  return merged;
}

async function readSettings(): Promise<AppSettings> {
  return materializeSettings(await getLocalStore().get<Partial<AppSettings>>("settings", "app"));
}

const settingsWriteChains = new WeakMap<object, Promise<unknown>>();

/** 移动端本地设置原子读改写：IndexedDB 单事务 / 内存同步更新，不拆成 get + put 两步。 */
async function mutateLocalSettings(mutate: (current: AppSettings) => AppSettings): Promise<AppSettings> {
  const store = getLocalStore();
  const atomic = (store as { update?: (name: "settings", key: string, updater: (current: Partial<AppSettings> | null) => Partial<AppSettings>) => Promise<Partial<AppSettings>> }).update;
  if (typeof atomic === "function") {
    const updated = await atomic.call(store, "settings", "app", (stored) => mutate(materializeSettings(stored)));
    return materializeSettings(updated);
  }
  // 兼容外部注入的旧版 LocalStore 实现：至少在当前上下文串行化完整读改写，避免并发丢更新。
  const previous = settingsWriteChains.get(store) ?? Promise.resolve();
  const task = previous.catch(() => undefined).then(async () => {
    const current = materializeSettings(await store.get<Partial<AppSettings>>("settings", "app"));
    const next = mutate(current);
    await store.put("settings", "app", next);
    return next;
  });
  settingsWriteChains.set(store, task.catch(() => undefined));
  return materializeSettings(await task);
}

const PROTOCOLS: ModelProtocol[] = ["openai_chat", "openai_responses", "anthropic", "gemini", "ollama"];

function pick<T extends object>(body: Record<string, unknown>, fields: string[]): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const f of fields) if (body[f] !== undefined) out[f] = body[f];
  return out as Partial<T>;
}

const NOVEL_FIELDS = ["title", "subtitle", "author", "genre", "tags", "synopsis", "coverKey", "status", "wordGoal", "targetChapters", "styleGuide", "pov", "forbiddenWords"];
const VOLUME_FIELDS = ["title", "summary", "orderIndex"];
const CHAPTER_FIELDS = ["title", "content", "summary", "notes", "orderIndex", "status"];

async function novelSummaries() {
  const store = getLocalStore();
  const novels = await store.list<Novel>("novels");
  const volumes = await store.list<Volume>("volumes");
  const chapters = await store.list<Chapter>("chapters");
  const items = novels
    .slice()
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .map((n) => {
      const chs = chapters.filter((c) => c.novelId === n.id);
      const done = chs.filter((c) => c.status === "done");
      const last = chs.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
      return {
        ...n,
        volumeCount: volumes.filter((v) => v.novelId === n.id).length,
        chapterCount: chs.length,
        wordCount: chs.reduce((s, c) => s + (c.wordCount ?? 0), 0),
        doneChapters: done.length,
        lastChapterId: last?.id ?? null,
      };
    });
  return { items };
}

async function treePayload(novelId: string, summary: boolean) {
  const store = getLocalStore();
  const novel = await store.get<Novel>("novels", novelId);
  if (!novel) throw new LocalApiError("作品不存在", 404);
  const volumes = (await store.list<Volume>("volumes")).filter((v) => v.novelId === novelId).sort((a, b) => a.orderIndex - b.orderIndex);
  const chapters = (await store.list<Chapter>("chapters")).filter((c) => c.novelId === novelId);
  const strip = (c: Chapter) => (summary ? { ...c, content: "" } : c);
  return {
    novel,
    volumes: volumes.map((v) => ({ ...v, chapters: chapters.filter((c) => c.volumeId === v.id).sort((a, b) => a.orderIndex - b.orderIndex).map(strip) })),
    looseChapters: chapters.filter((c) => !c.volumeId).sort((a, b) => a.orderIndex - b.orderIndex).map(strip),
  };
}

async function statsPayload(novelId: string, days: number) {
  const store = getLocalStore();
  const novel = await store.get<Novel>("novels", novelId);
  if (!novel) throw new LocalApiError("作品不存在", 404);
  const volumes = await store.list<Volume>("volumes");
  const chapters = (await store.list<Chapter>("chapters")).filter((c) => c.novelId === novelId).sort((a, b) => a.orderIndex - b.orderIndex);
  const totalWords = chapters.reduce((s, c) => s + (c.wordCount ?? 0), 0);
  const words = chapters.map((c) => c.wordCount ?? 0).sort((a, b) => a - b);
  const median = words.length ? words[Math.floor(words.length / 2)] : 0;
  const endDay = nowIso().slice(0, 10);
  const dailyTarget = Math.max(0, Math.round((await readSettings()).dailyWordGoal));
  return {
    novelId,
    generatedAt: nowIso(),
    timeZone: "UTC",
    range: { days, endDay },
    totalWords,
    todayWords: 0,
    weekWords: 0,
    monthWords: 0,
    recordedWords: 0,
    currentStreak: 0,
    daily: [],
    weekly: [],
    summary: { totalWords, activeDays: 0, averagePerCalendarDay: 0, averagePerActiveDay: 0, longestStreak: 0, bestDay: null },
    chapters: chapters.map((c) => ({
      id: c.id,
      title: c.title,
      volumeTitle: volumes.find((v) => v.id === c.volumeId)?.title ?? "",
      order: c.orderIndex,
      wordCount: c.wordCount ?? 0,
      status: c.status,
    })),
    distribution: {
      count: chapters.length,
      totalWords,
      averageWords: chapters.length ? Math.round(totalWords / chapters.length) : 0,
      medianWords: median,
      minWords: words[0] ?? 0,
      maxWords: words[words.length - 1] ?? 0,
      shortCount: words.filter((w) => w < 1000).length,
      longCount: words.filter((w) => w > 6000).length,
      statusCounts: chapters.reduce<Record<string, number>>((acc, c) => { acc[c.status] = (acc[c.status] ?? 0) + 1; return acc; }, {}),
    },
    goal: {
      targetWords: novel.wordGoal ?? 0,
      dailyTargetWords: dailyTarget,
      todayWords: 0,
      dailyPercent: 0,
      totalPercent: novel.wordGoal ? Math.min(100, Math.round((totalWords / novel.wordGoal) * 100)) : 0,
      remainingWords: Math.max(0, (novel.wordGoal ?? 0) - totalWords),
      estimatedDaysRemaining: null,
      estimatedCompletionDate: null,
    },
  };
}

const EMPTY_GET: Array<{ test: RegExp; payload: unknown }> = [
  { test: /^\/api\/chapters\/[^/]+\/versions$/, payload: { items: [] } },
  { test: /^\/api\/chapters\/[^/]+\/locks$/, payload: { items: [], locks: [] } },
  { test: /^\/api\/memory\/diffs\//, payload: { diffs: [] } },
  { test: /^\/api\/memory\/conflicts/, payload: { items: [] } },
  { test: /^\/api\/memory\//, payload: { items: [] } },
  { test: /^\/api\/presets/, payload: { items: [] } },
  { test: /^\/api\/agents/, payload: { items: [] } },
  { test: /^\/api\/mcp/, payload: { servers: [] } },
  { test: /^\/api\/chat/, payload: { items: [] } },
  { test: /^\/api\/archives/, payload: { items: [] } },
  { test: /^\/api\/provenance/, payload: { items: [] } },
  { test: /^\/api\/(search|universes|memes|assets|moodboards|characters|world|foreshadows|items|story|reader-comments|audit|spark|recovery|import|backup)/, payload: { items: [] } },
];
const SERVER_ONLY_WRITE = /^\/api\/(presets|agents|mcp|memory|chat|archives|provenance|ai\/(agent|audit|compare|task|style-arena)|import|backup|recovery|universes|memes|assets|moodboards|characters|world|foreshadows|items|story|reader-comments|audit|spark|search)/;

async function route(method: string, path: string, q: URLSearchParams, body: Record<string, unknown>, init?: RequestInit): Promise<Response> {
  const store = getLocalStore();
  /* ---- 混合模型档位网关 ---- */
  if (path === "/api/ai/providers/models" && method === "POST") {
    try {
      return json(await discoverLocalModels(body as never));
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  }
  if (path === "/api/ai/providers") {
    const state = await readProfiles();
    if (method === "GET") return json(await gatewayPayload(state));
    if (method === "POST") {
      const protocol = body.protocol as ModelProtocol;
      if (!PROTOCOLS.includes(protocol)) throw new LocalApiError("protocol 不正确");
      const name = String(body.name ?? "").trim();
      const baseUrl = String(body.baseUrl ?? "").trim();
      const model = String(body.model ?? "").trim();
      if (!name || !baseUrl || !model) throw new LocalApiError("名称、接口地址与模型必填");
      if (!/^https?:\/\//.test(baseUrl)) throw new LocalApiError("接口地址必须以 http:// 或 https:// 开头");
      const id = String(body.id ?? "").trim() || localId();
      const profile: ModelProfile = {
        id,
        name,
        preset: typeof body.preset === "string" ? body.preset : undefined,
        protocol,
        baseUrl,
        model,
        models: Array.isArray(body.models) ? (body.models as string[]) : undefined,
        contextWindow: Number(body.contextWindow ?? 128000),
        maxOutputTokens: Number(body.maxOutputTokens ?? 8192),
        temperature: typeof body.temperature === "number" ? body.temperature : undefined,
        reasoningEffort: (body.reasoningEffort as ModelProfile["reasoningEffort"]) ?? "off",
        capabilities: (body.capabilities as ModelProfile["capabilities"]) ?? { streaming: true, structuredOutput: "json_object", promptCaching: "none", reasoning: false, vision: false },
        allowLocalhost: Boolean(body.allowLocalhost),
        enabled: body.enabled !== false,
      };
      state.profiles = [...state.profiles.filter((p) => p.id !== id), profile];
      if (typeof body.apiKey === "string" && body.apiKey.trim()) await store.put("profileKeys", id, body.apiKey.trim());
      if (body.setAsDefault || !state.defaultProfileId) state.defaultProfileId = id;
      await writeProfiles(state);
      return json(await gatewayPayload(state), 201);
    }
    if (method === "PATCH") {
      const patchBody = body as { profile?: Record<string, unknown>; defaultProfileId?: string | null; roleAssignments?: RoleAssignments };
      if (patchBody.profile) {
        const id = String(patchBody.profile.id ?? "");
        const idx = state.profiles.findIndex((p) => p.id === id);
        if (idx < 0) throw new LocalApiError("档位不存在", 404);
        const next = { ...state.profiles[idx], ...pick<ModelProfile>(patchBody.profile, ["name", "preset", "protocol", "baseUrl", "model", "models", "contextWindow", "maxOutputTokens", "temperature", "reasoningEffort", "capabilities", "allowLocalhost", "enabled"]) };
        state.profiles[idx] = next;
        if (typeof patchBody.profile.apiKey === "string" && patchBody.profile.apiKey.trim()) await store.put("profileKeys", id, patchBody.profile.apiKey.trim());
        if (patchBody.profile.clearApiKey) await store.delete("profileKeys", id);
      }
      if (patchBody.defaultProfileId !== undefined) state.defaultProfileId = patchBody.defaultProfileId;
      if (patchBody.roleAssignments) state.roleAssignments = { ...state.roleAssignments, ...patchBody.roleAssignments };
      await writeProfiles(state);
      return json(await gatewayPayload(state));
    }
    if (method === "DELETE") {
      const id = (q.get("profileId") ?? String(body.profileId ?? "")).trim();
      if (!id) throw new LocalApiError("缺少 profileId 参数");
      state.profiles = state.profiles.filter((p) => p.id !== id);
      await store.delete("profileKeys", id);
      if (state.defaultProfileId === id) state.defaultProfileId = state.profiles[0]?.id ?? null;
      await writeProfiles(state);
      return json(await gatewayPayload(state));
    }
  }
  if (path === "/api/ai/chat" && method === "POST") {
    return localChatStreamResponse({
      novelId: (body.novelId as string) ?? null,
      chapterId: (body.chapterId as string) ?? null,
      message: String(body.message ?? ""),
      selection: (body.selection as string) ?? null,
      context: typeof body.context === "string" ? body.context : null,
      profileId: (body.profileId as string) ?? null,
      model: (body.model as string) ?? null,
      signal: init?.signal ?? undefined,
    });
  }
  /* ---- 上下文预览：本地轻量装配（与服务端同 raw 契约，预算语义一致） ---- */
  if (path === "/api/ai/context" && (method === "POST" || method === "GET")) {
    const novelId = (method === "GET" ? q.get("novelId") : String(body.novelId ?? "")) ?? "";
    const chapterId = (method === "GET" ? q.get("chapterId") : (body.chapterId as string | null)) || null;
    const selection = ((method === "GET" ? q.get("selection") : (body.selection as string)) ?? "").trim();
    const cfg: Partial<ContextConfig> = (method === "POST" ? (body.context as Partial<ContextConfig> | undefined) : undefined) ?? {};
    const budgetRaw = cfg.contextBudget ?? (await readSettings()).defaultContext.contextBudget;
    const budget = typeof budgetRaw === "number" && Number.isFinite(budgetRaw) && budgetRaw >= 0 ? budgetRaw : 0;
    const candidates = await assembleLocalContextSections({ novelId, chapterId, selection });
    // 预算裁剪：超预算时从低优先级开始丢弃（0 = 不限制），与服务端语义一致。
    const ordered = candidates.slice().sort((a, b) => b.priority - a.priority);
    const dropped: string[] = [];
    const sections: Array<Record<string, unknown>> = [];
    let used = 0;
    for (const sec of ordered) {
      const tokens = estimateTokens(sec.text);
      if (budget > 0 && used + tokens > budget) { dropped.push(sec.id); continue; }
      used += tokens;
      sections.push({ id: sec.id, label: sec.label, text: sec.text, tokens, included: true, priority: sec.priority });
    }
    return json({ sections, tokens: used, budget, dropped, memoryContext: null });
  }
  /* ---- 连接测试：OpenAI 兼容协议本地直连探针，其余协议明确降级 ---- */
  if (path === "/api/ai/providers/test" && method === "POST") {
    const id = String(body.profileId ?? "");
    const state = await readProfiles();
    const profile = state.profiles.find((p) => p.id === id);
    if (!profile) throw new LocalApiError("档位不存在", 404);
    return json(await testLocalProfile(profile));
  }
  /* ---- 设置 ---- */
  if (path === "/api/settings") {
    if (method === "GET") return json(await readSettings());
    if (method === "PATCH") {
      const patch = pick<AppSettings>(body, Object.keys(DEFAULT_APP_SETTINGS));
      if (Object.prototype.hasOwnProperty.call(patch, "goldenSnippets")) {
        const parsed = parseGoldenSnippetsArray((patch as Record<string, unknown>).goldenSnippets);
        if (parsed === null) throw new LocalApiError("goldenSnippets 格式不正确", 400);
        patch.goldenSnippets = parsed;
      }
      const next = await mutateLocalSettings((current) => {
        const merged: AppSettings = { ...current, ...patch };
        merged.models = unifyModelSettings(merged.models);
        return merged;
      });
      return json(next);
    }
    if (method === "POST") {
      const decoded = decodeGoldenSnippetsOperation(body.goldenSnippetsOp);
      if ("error" in decoded) {
        throw new LocalApiError(decoded.error === "format" ? "goldenSnippets 格式不正确" : "goldenSnippets 操作不合法", 400);
      }
      const next = await mutateLocalSettings((current) => ({
        ...current,
        goldenSnippets: applyGoldenSnippetsOperation(current.goldenSnippets, decoded.operation),
      }));
      return json(next);
    }
  }
  /* ---- 老版 providers 兼容 ---- */
  if (path === "/api/providers" && method === "GET") {
    const items = await store.list<Record<string, unknown>>("providers");
    const masked = [];
    for (const p of items) {
      const key = await store.get<string>("profileKeys", `provider:${p.id}`);
      masked.push({ ...p, hasApiKey: Boolean(key), apiKey: undefined });
    }
    return json({ items: masked });
  }
  if (path === "/api/providers" && method === "POST") {
    const id = localId();
    const row = { id, name: String(body.name ?? "").trim(), kind: body.kind ?? "deepseek", baseUrl: String(body.baseUrl ?? ""), models: Array.isArray(body.models) ? body.models : [], enabled: body.enabled !== false, createdAt: nowIso(), updatedAt: nowIso() };
    if (!row.name) throw new LocalApiError("服务名称不能为空");
    await store.put("providers", id, row);
    if (typeof body.apiKey === "string" && body.apiKey.trim()) await store.put("profileKeys", `provider:${id}`, body.apiKey.trim());
    return json({ ...row, hasApiKey: Boolean(body.apiKey) }, 201);
  }
  const providerMatch = /^\/api\/providers\/([^/]+)$/.exec(path);
  if (providerMatch) {
    const id = providerMatch[1];
    const row = await store.get<Record<string, unknown>>("providers", id);
    if (!row) throw new LocalApiError("服务不存在", 404);
    if (method === "PATCH") {
      const next = { ...row, ...pick<Record<string, unknown>>(body, ["name", "baseUrl", "models", "enabled"]), updatedAt: nowIso() };
      await store.put("providers", id, next);
      if (typeof body.apiKey === "string" && body.apiKey.trim()) await store.put("profileKeys", `provider:${id}`, body.apiKey.trim());
      return json({ ...next, hasApiKey: true });
    }
    if (method === "DELETE") {
      await store.delete("providers", id);
      await store.delete("profileKeys", `provider:${id}`);
      return json({ ok: true });
    }
  }
  /* ---- 书 ---- */
  if (path === "/api/novels") {
    if (method === "GET") return json(await novelSummaries());
    if (method === "POST") {
      const title = String(body.title ?? "").trim();
      if (!title) throw new LocalApiError("作品标题不能为空");
      const id = localId();
      const novel: Novel = {
        id, title, subtitle: "", author: "", genre: "玄幻", tags: [], synopsis: "", coverKey: "ink",
        status: "draft", wordGoal: 1000000, targetChapters: 300, styleGuide: "", pov: "", forbiddenWords: [],
        createdAt: nowIso(), updatedAt: nowIso(), lastOpenedAt: null,
        ...pick<Novel>(body, NOVEL_FIELDS),
      } as Novel;
      await store.put("novels", id, novel);
      await store.put("idmap", id, "");
      return json(novel, 201);
    }
  }
  const novelMatch = /^\/api\/novels\/([^/]+)(\/tree|\/stats)?$/.exec(path);
  if (novelMatch) {
    const id = novelMatch[1];
    const sub = novelMatch[2];
    const novel = await store.get<Novel>("novels", id);
    if (!novel) throw new LocalApiError("作品不存在", 404);
    if (sub === "/tree" && method === "GET") return json(await treePayload(id, q.get("view") === "summary"));
    if (sub === "/stats" && method === "GET") return json(await statsPayload(id, Number(q.get("days") ?? 30)));
    if (!sub && method === "GET") return json(novel);
    if (!sub && method === "PATCH") {
      if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== novel.updatedAt) throw new LocalApiError("作品已有新修改。请重新打开并核对后保存", 409);
      const next = { ...novel, ...pick<Novel>(body, NOVEL_FIELDS), updatedAt: nowIso() };
      await store.put("novels", id, next);
      return json(next);
    }
    if (!sub && method === "DELETE") {
      const chapters = await store.list<Chapter>("chapters");
      const volumes = await store.list<Volume>("volumes");
      for (const c of chapters) if (c.novelId === id) { await store.delete("chapters", c.id); await store.delete("blueprints", c.id); }
      for (const v of volumes) if (v.novelId === id) { await store.delete("volumes", v.id); await store.delete("outlines", `volume:${v.id}`); }
      await store.delete("outlines", `novel:${id}`);
      await store.delete("novels", id);
      return json({ ok: true });
    }
  }
  /* ---- 卷 ---- */
  if (path === "/api/volumes") {
    if (method === "GET") {
      const novelId = q.get("novelId");
      const items = (await store.list<Volume>("volumes")).filter((v) => !novelId || v.novelId === novelId).sort((a, b) => a.orderIndex - b.orderIndex);
      return json({ items });
    }
    if (method === "POST") {
      const novelId = String(body.novelId ?? "");
      if (!(await store.get("novels", novelId))) throw new LocalApiError("作品不存在", 404);
      const siblings = (await store.list<Volume>("volumes")).filter((v) => v.novelId === novelId);
      const id = localId();
      const volume: Volume = { id, novelId, title: String(body.title ?? "").trim() || "新卷", summary: "", orderIndex: siblings.length, createdAt: nowIso(), updatedAt: nowIso() };
      await store.put("volumes", id, volume);
      await store.put("idmap", id, "");
      return json(volume, 201);
    }
  }
  const volumeMatch = /^\/api\/volumes\/([^/]+)$/.exec(path);
  if (volumeMatch) {
    const id = volumeMatch[1];
    const volume = await store.get<Volume>("volumes", id);
    if (!volume) throw new LocalApiError("卷不存在", 404);
    if (method === "PATCH") {
      if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== volume.updatedAt) throw new LocalApiError("卷已有新修改。请重新打开并核对后保存", 409);
      const next = { ...volume, ...pick<Volume>(body, VOLUME_FIELDS), updatedAt: nowIso() };
      await store.put("volumes", id, next);
      return json(next);
    }
    if (method === "DELETE") {
      const chapters = await store.list<Chapter>("chapters");
      for (const c of chapters) if (c.volumeId === id) await store.put("chapters", c.id, { ...c, volumeId: null });
      await store.delete("volumes", id);
      await store.delete("outlines", `volume:${id}`);
      return json({ ok: true });
    }
  }
  /* ---- 章 ---- */
  if (path === "/api/chapters") {
    if (method === "GET") {
      const novelId = q.get("novelId");
      const volumeId = q.get("volumeId");
      let items = await store.list<Chapter>("chapters");
      if (novelId) items = items.filter((c) => c.novelId === novelId);
      if (volumeId) items = items.filter((c) => c.volumeId === volumeId);
      items.sort((a, b) => a.orderIndex - b.orderIndex);
      if (q.get("view") === "summary") items = items.map((c) => ({ ...c, content: "" }));
      return json({ items });
    }
    if (method === "POST") {
      const novelId = String(body.novelId ?? "");
      if (!(await store.get("novels", novelId))) throw new LocalApiError("作品不存在", 404);
      const volumeId = (body.volumeId as string) ?? null;
      const siblings = (await store.list<Chapter>("chapters")).filter((c) => c.novelId === novelId && (c.volumeId ?? null) === volumeId);
      const content = String(body.content ?? "");
      const id = localId();
      const chapter: Chapter = {
        id, novelId, volumeId, title: String(body.title ?? "").trim() || "新章节", content, summary: "",
        status: "draft", orderIndex: siblings.length, wordCount: countWords(content), notes: "",
        createdAt: nowIso(), updatedAt: nowIso(),
      };
      await store.put("chapters", id, chapter);
      await store.put("idmap", id, "");
      return json(chapter, 201);
    }
  }
  const chapterMatch = /^\/api\/chapters\/([^/]+)(\/move)?$/.exec(path);
  if (chapterMatch) {
    const id = chapterMatch[1];
    const sub = chapterMatch[2];
    const chapter = await store.get<Chapter>("chapters", id);
    if (!chapter) throw new LocalApiError("章节不存在", 404);
    if (sub === "/move" && method === "POST") {
      const targetVolume = (body.volumeId as string) ?? null;
      const all = await store.list<Chapter>("chapters");
      const siblings = all.filter((c) => c.novelId === chapter.novelId && (c.volumeId ?? null) === targetVolume && c.id !== id).sort((a, b) => a.orderIndex - b.orderIndex);
      const idx = Math.max(0, Math.min(Number(body.orderIndex ?? siblings.length), siblings.length));
      siblings.splice(idx, 0, { ...chapter, volumeId: targetVolume });
      for (let i = 0; i < siblings.length; i += 1) await store.put("chapters", siblings[i].id, { ...siblings[i], orderIndex: i, updatedAt: nowIso() });
      return json(await store.get<Chapter>("chapters", id));
    }
    if (!sub && method === "GET") return json(chapter);
    if (!sub && method === "PATCH") {
      if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== chapter.updatedAt) throw new LocalApiError("章节已有新修改。请复制需要保留的内容，再打开已保存版本合并。", 409);
      const patch = pick<Chapter>(body, CHAPTER_FIELDS);
      if (typeof patch.content === "string") {
        // 与服务端一致：正文原样落库（编辑器送 HTML），字数以 countWords 重算。
        patch.wordCount = countWords(patch.content);
      }
      const next = { ...chapter, ...patch, updatedAt: nowIso() };
      await store.put("chapters", id, next);
      return json(next);
    }
    if (!sub && method === "DELETE") {
      await store.delete("chapters", id);
      await store.delete("blueprints", id);
      return json({ ok: true });
    }
  }
  /* ---- 大纲 / 蓝图 ---- */
  const outlineNovel = /^\/api\/outlines\/novel\/([^/]+)$/.exec(path);
  if (outlineNovel) {
    const key = `novel:${outlineNovel[1]}`;
    const stored = (await store.get<Record<string, unknown>>("outlines", key)) ?? {};
    if (method === "GET") return json({ premise: "", theme: "", tone: "", mainPlot: "", subplots: [], characterArcs: [], worldRules: [], ending: "", hooks: [], ...stored });
    if (method === "PATCH") {
      const next = { ...stored, ...pick<Record<string, unknown>>(body, ["premise", "theme", "tone", "mainPlot", "subplots", "characterArcs", "worldRules", "ending", "hooks"]), updatedAt: nowIso() };
      await store.put("outlines", key, next);
      return json(next);
    }
  }
  const outlineVolume = /^\/api\/outlines\/volume\/([^/]+)$/.exec(path);
  if (outlineVolume) {
    const key = `volume:${outlineVolume[1]}`;
    const stored = (await store.get<Record<string, unknown>>("outlines", key)) ?? {};
    if (method === "GET") return json({ summary: "", arcGoal: "", keyEvents: [], foreshadowPlan: [], ...stored });
    if (method === "PATCH") {
      const next = { ...stored, ...pick<Record<string, unknown>>(body, ["summary", "arcGoal", "keyEvents", "foreshadowPlan"]), updatedAt: nowIso() };
      await store.put("outlines", key, next);
      return json(next);
    }
  }
  const blueprint = /^\/api\/chapters\/([^/]+)\/blueprint$/.exec(path);
  if (blueprint) {
    const id = blueprint[1];
    const stored = (await store.get<Record<string, unknown>>("blueprints", id)) ?? {};
    if (method === "GET") return json({ goal: "", pov: "", conflict: "", emotionalArc: "", scenes: [], plotPoints: [], hooks: [], suspense: "medium", twist: "medium", targetWords: 3000, notes: "", ...stored });
    if (method === "PATCH") {
      const next = { ...stored, ...pick<Record<string, unknown>>(body, ["goal", "pov", "conflict", "emotionalArc", "scenes", "plotPoints", "hooks", "suspense", "twist", "targetWords", "notes"]), updatedAt: nowIso() };
      await store.put("blueprints", id, next);
      return json(next);
    }
  }
  /* ---- 服务端副作用域：读空契约 / 写明确拒绝 ---- */
  if (method === "GET") {
    for (const entry of EMPTY_GET) if (entry.test.test(path)) return json(entry.payload);
  }
  if (SERVER_ONLY_WRITE.test(path) && method !== "GET") {
    return json({ error: "本地离线模式不支持该操作，请绑定云端中枢后使用" }, 400);
  }
  // 未知 GET 一律空契约兜底，保证 local 态任何页面不产生 404 报错；写操作明确拒绝。
  if (method === "GET") return json({ items: [] });
  return json({ error: `本地离线模式暂不支持该接口：${method} ${path}` }, 404);
}

/** hubFetch 的 local 态出口：返回与中枢同契约的合成 Response（含 SSE）。 */
export async function localFetch(url: string, init?: RequestInit): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const u = new URL(url, "http://yanfield.local");
  const path = u.pathname.replace(/^\/yanfield/, "");
  let body: Record<string, unknown> = {};
  if (init?.body) {
    try { body = JSON.parse(String(init.body)) as Record<string, unknown>; } catch { throw new LocalApiError("请求体不是合法 JSON"); }
  }
  try {
    return await route(method, path, u.searchParams, body, init);
  } catch (error) {
    if (error instanceof LocalApiError) return json({ error: error.message }, error.status);
    return json({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
}
