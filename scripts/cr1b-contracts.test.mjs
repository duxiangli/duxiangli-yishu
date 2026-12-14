/**
 * 洁净室 Phase CR-1b 契约测试（test-first）：锁定 11 个客户端 / UI 基础模块的公开行为。
 *
 * 覆盖：
 *  - lib/client/api.ts：前缀拼装、JSON 执行器、错误体归类、401 广播与鉴权豁免、
 *    Cloud Hub Bearer 注入、移动端只读镜像回退、SSE 分帧/终态/断流/中止、各流式封装与 locale 注入、事件总线
 *  - lib/types.ts：门面 7 个子模块的运行时键必须全部透出
 *  - lib/ui/*（9 个）：剪贴板、cn 与格式化族、composedPath、实体色调、hooks 初值、
 *    浮层动画状态、portal 回退、会话 LRU、主题解析与落地
 *
 * 纯 node:assert + 假 DOM / 假 fetch，零外网。打包产物落在 node_modules/.cache（git-ignored），
 * 三方包走 external，由 Node 从仓库 node_modules 解析（React 是 CJS，混进 ESM bundle 会炸）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);

/* ================================================================== *
 * 假 DOM / 假窗口（模块在调用时才读取 window / document，故可先装后导入）
 * ================================================================== */

function eventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of [...(listeners.get(event.type) ?? [])]) fn(event);
      return true;
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

class FakeStorage {
  constructor(seed = {}) {
    this.map = new Map(Object.entries(seed));
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.map.set(key, String(value));
  }
  removeItem(key) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
  key(index) {
    return [...this.map.keys()][index] ?? null;
  }
  get length() {
    return this.map.size;
  }
}

let elementSeq = 0;
class FakeHTMLElement {
  constructor() {
    this.__fakeElement = true;
  }
  addEventListener() {}
  removeEventListener() {}
}
class FakeShadowRoot {
  constructor(host = null) {
    this.host = host;
    this.__fakeShadowRoot = true;
  }
}
class FakeEl extends FakeHTMLElement {
  constructor({ tag = "div", connected = true, rect = { left: 0, top: 0, width: 320, height: 480 } } = {}) {
    super();
    this.__id = `el${++elementSeq}`;
    this.tagName = tag.toUpperCase();
    this.dataset = {};
    this.style = {};
    this.className = "";
    this.isConnected = connected;
    this.inert = false;
    this.shadowRoot = null;
    this.rootNode = null;
    this.animations = [];
    this.attributes = new Set();
    this.rect = rect;
    this.children = [];
    this.removed = false;
    this.focused = 0;
    this.focusedOptions = [];
    this.rectCalls = 0;
    this.isContentEditable = false;
  }
  setAttribute(name) {
    this.attributes.add(name);
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
  hasAttribute(name) {
    return this.attributes.has(name);
  }
  contains(node) {
    if (node === this) return true;
    return this.children.includes(node);
  }
  closest(selector) {
    return selector === "[inert]" && this.inert ? this : null;
  }
  getRootNode() {
    return this.rootNode ?? document;
  }
  getBoundingClientRect() {
    this.rectCalls += 1;
    return this.rect;
  }
  getAnimations() {
    return this.animations;
  }
  focus(options) {
    this.focused += 1;
    this.focusedOptions.push(options);
    document.activeElement = this;
  }
  blur() {}
  select() {}
  remove() {
    this.removed = true;
    this.isConnected = false;
  }
  appendChild(child) {
    this.children.push(child);
  }
  addEventListener() {}
  removeEventListener() {}
  get clientWidth() {
    return this.rect.width;
  }
  get clientHeight() {
    return this.rect.height;
  }
}

const documentElement = new FakeEl({ tag: "html" });
const bodyEl = new FakeEl({ tag: "body" });
documentElement.rootNode = null;
bodyEl.rootNode = null;

const created = [];
const selection = {
  rangeCount: 0,
  removedAll: 0,
  added: [],
  getRangeAt() {
    return { cloneRange: () => ({ kind: "range" }) };
  },
  removeAllRanges() {
    this.removedAll += 1;
  },
  addRange(range) {
    this.added.push(range);
  },
};

const document = eventTarget();
document.documentElement = documentElement;
document.body = bodyEl;
document.activeElement = bodyEl;
document.createElement = (tag) => {
  const element = new FakeEl({ tag });
  created.push(element);
  return element;
};
document.execCommand = () => true;
document.getSelection = () => selection;

const clipboardWrites = [];
let clipboardImpl = "ok";
const navigatorStub = {
  onLine: true,
  clipboard: {
    async writeText(text) {
      if (clipboardImpl === "throw") throw new Error("blocked");
      clipboardWrites.push(text);
    },
  },
};

const mediaState = { dark: false };
const localStorageStub = new FakeStorage();
const computedStyles = new Map();

const windowStub = eventTarget();
Object.assign(windowStub, {
  localStorage: localStorageStub,
  innerWidth: 1280,
  innerHeight: 800,
  document,
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
  getSelection: () => selection,
  matchMedia: (query) => ({
    matches: mediaState.dark,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }),
  getComputedStyle: (element) => ({
    getPropertyValue: (name) => computedStyles.get(element)?.get(name) ?? "",
  }),
});
class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

/** Node 里 navigator / localStorage 等是只读 getter，只能重定义属性。 */
function defineGlobal(name, value) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true, enumerable: true });
}

defineGlobal("window", windowStub);
defineGlobal("document", document);
defineGlobal("navigator", navigatorStub);
defineGlobal("ResizeObserver", FakeResizeObserver);
defineGlobal("localStorage", localStorageStub);
defineGlobal("self", windowStub);
defineGlobal("HTMLElement", FakeHTMLElement);
defineGlobal("ShadowRoot", FakeShadowRoot);

/* ================================================================== *
 * 打包：产物落 node_modules/.cache（git-ignored），三方包 external
 * ================================================================== */
const bundleDir = path.join(root, "node_modules/.cache/yanfield-cr1b");
fs.mkdirSync(bundleDir, { recursive: true });
const entry = path.join(bundleDir, "entry.ts");
const bundle = path.join(bundleDir, "bundle.mjs");

const reexports = [
  ["api", "src/yanfield/lib/client/api.ts"],
  ["types", "src/yanfield/lib/types.ts"],
  ["tNovel", "src/yanfield/lib/types/novel.ts"],
  ["tStory", "src/yanfield/lib/types/story.ts"],
  ["tWorkspace", "src/yanfield/lib/types/workspace.ts"],
  ["tAi", "src/yanfield/lib/types/ai.ts"],
  ["tSettings", "src/yanfield/lib/types/settings.ts"],
  ["tConstants", "src/yanfield/lib/types/constants.ts"],
  ["tMemory", "src/yanfield/lib/types/memory.ts"],
  ["clipboard", "src/yanfield/lib/ui/clipboard.ts"],
  ["cn", "src/yanfield/lib/ui/cn.ts"],
  ["composed", "src/yanfield/lib/ui/composed.ts"],
  ["entityTone", "src/yanfield/lib/ui/entity-tone.ts"],
  ["hooks", "src/yanfield/lib/ui/hooks.ts"],
  ["overlayMotion", "src/yanfield/lib/ui/overlay-motion.ts"],
  ["portal", "src/yanfield/lib/ui/portal.ts"],
  ["sessionCache", "src/yanfield/lib/ui/session-cache.ts"],
  ["theme", "src/yanfield/lib/ui/theme.ts"],
  ["hub", "src/yanfield/lib/mobile/hub-connection.ts"],
  ["draftStatus", "src/yanfield/lib/mobile/draft-status.ts"],
  ["i18n", "src/yanfield/lib/i18n/core.ts"],
  ["unauthorized", "src/yanfield/lib/auth/unauthorized.ts"],
  ["panelLayout", "src/yanfield/lib/ui/panel-layout.ts"],
];

fs.writeFileSync(
  entry,
  reexports.map(([name, rel]) => `export * as ${name} from ${JSON.stringify(abs(rel))};`).join("\n"),
  "utf8",
);

await esbuild.build({
  entryPoints: [entry],
  outfile: bundle,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  external: ["node:sqlite"],
  alias: {
    "@": abs("src/yanfield"),
    "next/server": abs("src/shims/next-server.ts"),
  },
  logLevel: "silent",
});

const mod = await import(pathToFileURL(bundle).href);
const {
  api, types, tNovel, tStory, tWorkspace, tAi, tSettings, tConstants, tMemory,
  clipboard, cn, composed, entityTone, hooks, overlayMotion, portal, sessionCache, theme,
  hub, draftStatus, i18n, unauthorized, panelLayout,
} = mod;

/* ------------------------------------------------------------------ *
 * fetch 桩
 * ------------------------------------------------------------------ */
const fetchCalls = [];
let fetchPlan = () => new Response("{}", { status: 200 });
const realFetch = globalThis.fetch;
const fetchStub = async (url, init) => {
  fetchCalls.push({ url: String(url), init });
  return fetchPlan(String(url), init);
};
defineGlobal("fetch", fetchStub);

const jsonResponse = (payload, status = 200) =>
  new Response(typeof payload === "string" ? payload : JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

const encoder = new TextEncoder();
function sseResponse(chunks, { status = 200, contentType = "text/event-stream", onCancel, open = false } = {}) {
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      if (!open) controller.close();
    },
    cancel() {
      if (onCancel) onCancel();
    },
  });
  return new Response(stream, { status, headers: { "content-type": contentType } });
}

const headerOf = (init, name) => new Headers(init?.headers ?? {}).get(name);

function eventsCollector() {
  const seen = [];
  return { seen, onEvent: (event) => seen.push(event) };
}

async function rejectsWith(fn, predicate) {
  try {
    await fn();
  } catch (error) {
    predicate(error);
    return;
  }
  assert.fail("预期抛错但没有抛");
}

try {
  /* ================================================================
   * T1 前缀拼装与 ApiError
   * ============================================================== */
  {
    assert.equal(api.apiUrl("/api/novels"), "/yanfield/api/novels");
    assert.equal(api.apiUrl("/yanfield/api/novels"), "/yanfield/api/novels");
    assert.equal(api.apiUrl("https://hub.example.com/api/x"), "https://hub.example.com/api/x");

    const error = new api.ApiError("锁金句违约", 409, { errors: [] });
    assert.ok(error instanceof Error);
    assert.equal(error.name, "ApiError");
    assert.equal(error.status, 409);
    assert.deepEqual(error.details, { errors: [] });
    assert.equal(new api.ApiError("x", 400).details, undefined);
    console.log("[cr1b] T1 passed (apiUrl prefix, ApiError shape)");
  }

  /* ================================================================
   * T2 parseResponse 归类
   * ============================================================== */
  {
    assert.deepEqual(await api.parseResponse(jsonResponse({ ok: 1 })), { ok: 1 });
    assert.equal(await api.parseResponse(jsonResponse("")), null);
    assert.equal(await api.parseResponse(jsonResponse("plain text", 200)), "plain text");

    await rejectsWith(
      () => api.parseResponse(jsonResponse({ error: "书稿不存在" }, 404)),
      (error) => {
        assert.ok(error instanceof api.ApiError);
        assert.equal(error.status, 404);
        assert.equal(error.message, i18n.t("书稿不存在"), "服务端错误文案必须走 i18n 词典");
      },
    );

    await rejectsWith(
      () =>
        api.parseResponse(
          jsonResponse({ error: { message: "锁金句违约", code: "LOCK_VIOLATION", errors: [{ code: "A" }] } }, 409),
        ),
      (error) => {
        assert.equal(error.status, 409);
        assert.equal(error.message, i18n.t("锁金句违约"));
        assert.equal(error.details.code, "LOCK_VIOLATION", "结构化 error 整体进 details");
      },
    );

    await rejectsWith(
      () => api.parseResponse(jsonResponse({ details: { field: "title" } }, 422)),
      (error) => {
        assert.equal(error.status, 422);
        assert.match(error.message, /422/, "无 error 字段时回落到带状态码的通用文案");
        assert.deepEqual(error.details, { field: "title" });
      },
    );

    await rejectsWith(
      () => api.parseResponse(jsonResponse("", 503)),
      (error) => assert.match(error.message, /503/),
    );
    console.log("[cr1b] T2 passed (parseResponse: json / empty / text / string error / structured error / details)");
  }

  /* ================================================================
   * T3 JSON 执行器：方法、头、体、401、Hub Bearer
   * ============================================================== */
  {
    const authEvents = [];
    windowStub.addEventListener(unauthorized.AUTH_REQUIRED_EVENT, (event) => authEvents.push(event.detail));

    fetchCalls.length = 0;
    fetchPlan = () => jsonResponse({ items: [1, 2] });
    assert.deepEqual(await api.apiGet("/api/novels"), { items: [1, 2] });
    assert.equal(fetchCalls[0].url, "/yanfield/api/novels");
    assert.equal(fetchCalls[0].init.method, undefined, "GET 不带 method");
    assert.equal(fetchCalls[0].init.cache, "no-store", "只读 GET 必须绕过 HTTP 缓存");

    fetchCalls.length = 0;
    fetchPlan = () => jsonResponse({ ok: true });
    await api.apiPost("/api/novels", { title: "夜雨" });
    assert.equal(fetchCalls[0].init.method, "POST");
    assert.equal(fetchCalls[0].init.body, JSON.stringify({ title: "夜雨" }));
    assert.equal(headerOf(fetchCalls[0].init, "content-type"), "application/json");

    fetchCalls.length = 0;
    await api.apiDelete("/api/novels/n1");
    assert.equal(fetchCalls[0].init.method, "DELETE");
    assert.equal(fetchCalls[0].init.body, undefined, "无 body 时不序列化");
    assert.equal(headerOf(fetchCalls[0].init, "content-type"), null, "无 body 时不得带 JSON content-type");

    fetchCalls.length = 0;
    await api.apiPatch("/api/novels/n1", { title: "改" });
    assert.equal(fetchCalls[0].init.method, "PATCH");
    fetchCalls.length = 0;
    await api.apiPut("/api/novels/n1", { title: "换" });
    assert.equal(fetchCalls[0].init.method, "PUT");

    // 401：受保护接口广播解锁事件；login/status/logout/health 豁免
    authEvents.length = 0;
    fetchPlan = () => jsonResponse({ error: "未授权" }, 401);
    await rejectsWith(
      () => api.apiGet("/api/novels"),
      (error) => assert.equal(error.status, 401),
    );
    assert.equal(authEvents.length, 1, "401 必须广播一次解锁事件");
    assert.equal(authEvents[0].url, "/api/novels");

    authEvents.length = 0;
    await rejectsWith(() => api.apiGet("/api/auth/status"), () => undefined);
    assert.equal(authEvents.length, 0, "鉴权入口自身 401 不得触发解锁广播");

    authEvents.length = 0;
    await rejectsWith(() => api.apiPost("/api/ai/chat", {}), () => undefined);
    assert.equal(authEvents.length, 1, "写请求 401 同样要广播");
    windowStub.removeEventListener(unauthorized.AUTH_REQUIRED_EVENT, () => undefined);

    // Cloud Hub：前缀换成中枢地址并注入 Bearer（中枢模式只在移动壳里成立）
    globalThis.__YANFIELD_MOBILE__ = true;
    assert.equal(
      hub.activateHubConnection({ hubUrl: "http://hub.example.com", token: "t".repeat(24) }),
      false,
      "公网明文地址必须被拒",
    );
    assert.equal(hub.activateHubConnection({ hubUrl: "https://hub.example.com", token: "t".repeat(24) }), true);
    try {
      assert.equal(api.apiUrl("/api/novels"), "https://hub.example.com/yanfield/api/novels");
      fetchCalls.length = 0;
      fetchPlan = () => jsonResponse({ items: [] });
      await api.apiGet("/api/novels");
      assert.equal(fetchCalls[0].url, "https://hub.example.com/yanfield/api/novels");
      assert.equal(headerOf(fetchCalls[0].init, "authorization"), `Bearer ${"t".repeat(24)}`, "中枢模式必须带 Bearer");
    } finally {
      hub.deactivateHubConnection();
      delete globalThis.__YANFIELD_MOBILE__;
    }
    assert.equal(api.apiUrl("/api/novels"), "/yanfield/api/novels", "断开中枢后回到本机前缀");
    console.log("[cr1b] T3 passed (methods/headers/body, 401 broadcast + bypass, Hub base + Bearer)");
  }

  /* ================================================================
   * T4 移动端只读镜像回退
   * ============================================================== */
  {
    globalThis.__YANFIELD_MOBILE__ = true;
    hub.activateHubConnection({ hubUrl: "https://hub.example.com", token: "m".repeat(24) });
    draftStatus.resetDraftStatus();
    try {
      fetchCalls.length = 0;
      fetchPlan = () => jsonResponse({ items: [{ id: "n1" }] });
      const live = await api.apiGet("/api/novels");
      assert.deepEqual(live, { items: [{ id: "n1" }] });
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(draftStatus.getDraftStatus().cacheFallback, false, "在线成功必须清掉离线标记");

      fetchPlan = () => {
        throw new TypeError("fetch failed");
      };
      const offline = await api.apiGet("/api/novels");
      assert.deepEqual(offline, live, "断网时只读 GET 必须回退到本地镜像");
      assert.equal(draftStatus.getDraftStatus().cacheFallback, true, "回退必须广播离线缓存标记");

      fetchPlan = () => {
        throw new TypeError("fetch failed");
      };
      await rejectsWith(
        () => api.apiGet("/api/memory/search"),
        (error) => assert.ok(error instanceof TypeError, "非只读路径不得回退，错误原样上抛"),
      );
    } finally {
      hub.deactivateHubConnection();
      delete globalThis.__YANFIELD_MOBILE__;
      draftStatus.resetDraftStatus();
    }
    console.log("[cr1b] T4 passed (mobile read-only mirror: live fill, offline fallback, non-cacheable rethrow)");
  }

  /* ================================================================
   * T5 SSE 分帧
   * ============================================================== */
  {
    fetchPlan = () =>
      sseResponse(['data: {"type":"delta","text":"甲"}\n', '\ndata: {"type":"delta","text":"乙"}\n\ndata: [DONE]\n\n']);
    const split = eventsCollector();
    await api.streamAiChat({ novelId: "n1" }, split);
    assert.deepEqual(
      split.seen.map((event) => event.text),
      ["甲", "乙"],
      "跨 chunk 被劈开的事件帧必须拼回",
    );

    fetchPlan = () => sseResponse(['data: {"type":"delta","text":"丙"}\r\n\r\ndata: [DONE]\r\n\r\n']);
    const crlf = eventsCollector();
    await api.streamAiChat({ novelId: "n1" }, crlf);
    assert.equal(crlf.seen.length, 1, "CRLF 空行同样是帧分隔符");

    fetchPlan = () => sseResponse(['data: {"type":"a"}\ndata: {"type":"b"}\n\ndata: [DONE]\n\n']);
    const multi = eventsCollector();
    await api.streamAiChat({ novelId: "n1" }, multi);
    assert.deepEqual(multi.seen.map((event) => event.type), ["a", "b"], "一个块里的多条 data: 都要发");

    fetchPlan = () => sseResponse(['data: {"type":"done"}\n\n']);
    const terminal = eventsCollector();
    await api.streamAiChat({ novelId: "n1" }, terminal);
    assert.equal(terminal.seen.length, 1, "终态事件本身是合法收尾，不需要 [DONE]");

    fetchPlan = () => sseResponse(['data: {"type":"delta","text":"尾"}']);
    const tail = eventsCollector();
    await rejectsWith(
      () => api.streamAiChat({ novelId: "n1" }, tail),
      (error) => {
        assert.equal(error.status, 502);
        assert.equal(error.details.code, "AI_STREAM_TRUNCATED", "无终态事件即断流");
      },
    );
    assert.equal(tail.seen.length, 1, "尾包没有空行也要发出去");

    const controller = new AbortController();
    controller.abort();
    fetchPlan = () => sseResponse(['data: {"type":"delta","text":"被中止"}\n\n']);
    const aborted = eventsCollector();
    await api.streamAiChat({ novelId: "n1" }, { ...aborted, signal: controller.signal });
    console.log("[cr1b] T5 passed (SSE: split frames, CRLF, multi-data block, terminal, truncation, abort)");
  }

  /* ================================================================
   * T6 SSE 错误映射
   * ============================================================== */
  {
    const authEvents = [];
    windowStub.addEventListener(unauthorized.AUTH_REQUIRED_EVENT, (event) => authEvents.push(event.detail));

    fetchPlan = () => jsonResponse({ error: "令牌无效" }, 401);
    await rejectsWith(
      () => api.streamAiChat({ novelId: "n1" }, eventsCollector()),
      (error) => {
        assert.equal(error.status, 401);
        assert.equal(error.message, i18n.t("令牌无效"));
      },
    );
    assert.equal(authEvents.length, 1, "流式 401 同样广播解锁");

    fetchPlan = () => jsonResponse({ ok: true }, 200);
    await rejectsWith(
      () => api.streamAiChat({ novelId: "n1" }, eventsCollector()),
      (error) => {
        assert.equal(error.status, 502);
        assert.equal(error.details.code, "AI_UPSTREAM_PROTOCOL_ERROR");
        assert.equal(error.details.errors[0].code, "AI_HTTP_200_JSON_ERROR");
      },
    );

    fetchPlan = () => new Response(null, { status: 200, headers: { "content-type": "text/event-stream" } });
    await rejectsWith(
      () => api.streamAiChat({ novelId: "n1" }, eventsCollector()),
      (error) => {
        assert.equal(error.status, 500);
        assert.equal(error.message, i18n.t("服务端没有返回流式响应"));
      },
    );

    let canceled = 0;
    fetchPlan = () => sseResponse(['data: {"oops"\n\n'], { open: true, onCancel: () => (canceled += 1) });
    await rejectsWith(
      () => api.streamAiChat({ novelId: "n1" }, eventsCollector()),
      (error) => {
        assert.equal(error.status, 502);
        assert.equal(error.details.code, "AI_STREAM_MALFORMED");
      },
    );
    assert.ok(canceled >= 1, "解析失败必须 cancel reader，释放上游连接");

    fetchPlan = () => sseResponse(['data: {"type":"delta"}\n\n']);
    await rejectsWith(
      () => api.streamAiChat({ novelId: "n1" }, eventsCollector()),
      (error) => assert.equal(error.details.code, "AI_STREAM_TRUNCATED"),
    );
    windowStub.removeEventListener(unauthorized.AUTH_REQUIRED_EVENT, () => undefined);
    console.log("[cr1b] T6 passed (SSE 401 / non-SSE 502 / no body 500 / malformed / truncated + reader.cancel)");
  }

  /* ================================================================
   * T7 流式封装与 locale 注入
   * ============================================================== */
  {
    const disposeLocale = i18n.installLocaleBridge({ getLocale: () => "en", subscribe: () => () => undefined });
    const doneStream = () => sseResponse(['data: {"type":"done"}\n\n']);
    const callAndCapture = async (invoke) => {
      fetchCalls.length = 0;
      fetchPlan = doneStream;
      await invoke();
      return { url: fetchCalls[0].url, body: fetchCalls[0].init.body, headers: fetchCalls[0].init };
    };

    const chat = await callAndCapture(() => api.streamAiChat({ novelId: "n1", message: "hi" }, eventsCollector()));
    assert.equal(chat.url, "/yanfield/api/ai/chat");
    assert.equal(chat.headers.method, "POST");
    assert.equal(headerOf(chat.headers, "content-type"), "application/json");
    assert.equal(JSON.parse(chat.body).locale, "en", "对话流必须注入当前界面语言");

    const agent = await callAndCapture(() => api.streamAiAgent({ novelId: "n1" }, eventsCollector()));
    assert.equal(agent.url, "/yanfield/api/ai/agent");
    assert.equal(JSON.parse(agent.body).locale, "en");

    const compare = await callAndCapture(() => api.streamAiCompare({ novelId: "n1", chapterId: null }, eventsCollector()));
    assert.equal(compare.url, "/yanfield/api/ai/compare");
    assert.equal(JSON.parse(compare.body).locale, "en");

    const task = await callAndCapture(() => api.streamAiTask({ novelId: "n1" }, eventsCollector()));
    assert.equal(task.url, "/yanfield/api/ai/task");
    assert.equal(JSON.parse(task.body).locale, "en");

    const codex = await callAndCapture(() => api.streamAiCodex({ novelId: "n1", message: "查" }, eventsCollector()));
    assert.equal(codex.url, "/yanfield/api/ai/codex");
    assert.equal("locale" in JSON.parse(codex.body), false, "codex 不自带 locale 注入");

    const arena = await callAndCapture(() =>
      api.streamStyleArena({ novelId: "n1", prompt: "试", styles: [] }, eventsCollector()),
    );
    assert.equal(arena.url, "/yanfield/api/ai/style-arena");

    const sandbox = await callAndCapture(() =>
      api.streamSandbox({ novelId: "n1", sandboxId: "sb/1", mode: "model" }, eventsCollector()),
    );
    assert.equal(sandbox.url, "/yanfield/api/sandboxes/sb%2F1/generate", "sandboxId 必须编码");

    const audit = await callAndCapture(() => api.streamAiAudit({ novelId: "n1" }, eventsCollector()));
    assert.equal(audit.url, "/yanfield/api/ai/audit");

    fetchCalls.length = 0;
    fetchPlan = () => jsonResponse({ ok: true });
    await api.cancelStyleArenaLane("run/1", "lane 2");
    assert.equal(fetchCalls[0].url, "/yanfield/api/ai/style-arena/run%2F1/cancel");
    assert.deepEqual(JSON.parse(fetchCalls[0].init.body), { laneId: "lane 2" });
    disposeLocale();
    console.log("[cr1b] T7 passed (stream wrappers, locale injection, encoded ids, arena cancel)");
  }

  /* ================================================================
   * T8 数据变更事件总线
   * ============================================================== */
  {
    const seen = [];
    const listener = (event) => seen.push(event.detail);
    windowStub.addEventListener(api.DATA_CHANGED_EVENT, listener);
    api.notifyDataChanged("novels");
    windowStub.removeEventListener(api.DATA_CHANGED_EVENT, listener);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].topic, "novels");
    assert.equal(typeof seen[0].at, "number");

    let restored = 0;
    const restoredListener = () => (restored += 1);
    windowStub.addEventListener(api.BACKUP_RESTORED_EVENT, restoredListener);
    api.notifyBackupRestored();
    windowStub.removeEventListener(api.BACKUP_RESTORED_EVENT, restoredListener);
    assert.equal(restored, 1);
    assert.equal(typeof localStorageStub.getItem(api.BACKUP_RESTORED_EVENT), "string", "跨面板同步靠时间戳");

    assert.equal(api.DATA_CHANGED_EVENT, "yanfield:data-changed");
    assert.equal(api.BACKUP_RESTORED_EVENT, "yanfield:backup-restored");
    console.log("[cr1b] T8 passed (data-changed detail, backup-restored event + storage stamp)");
  }

  /* ================================================================
   * T9 types 门面完整性
   * ============================================================== */
  {
    const barrels = [tNovel, tStory, tWorkspace, tAi, tSettings, tConstants, tMemory];
    const expected = new Set(barrels.flatMap((barrel) => Object.keys(barrel)));
    const actual = new Set(Object.keys(types));
    const missing = [...expected].filter((key) => !actual.has(key));
    const extra = [...actual].filter((key) => !expected.has(key));
    assert.deepEqual(missing, [], "门面必须透出全部子模块运行时导出");
    assert.deepEqual(extra, [], "门面不得凭空多加导出");
    assert.ok(actual.size > 0, "门面至少导出常量表等运行时值");
    console.log(`[cr1b] T9 passed (types barrel: ${actual.size} runtime exports = 7 submodules union)`);
  }

  /* ================================================================
   * T10 剪贴板
   * ============================================================== */
  {
    clipboardWrites.length = 0;
    clipboardImpl = "ok";
    await clipboard.copyText("正文片段");
    assert.deepEqual(clipboardWrites, ["正文片段"]);

    clipboardImpl = "throw";
    created.length = 0;
    selection.rangeCount = 2;
    selection.removedAll = 0;
    selection.added = [];
    const active = new FakeEl({ tag: "input" });
    document.activeElement = active;
    await clipboard.copyText("回退路径");
    const area = created.at(-1);
    assert.equal(area.tagName, "TEXTAREA");
    assert.equal(area.value, "回退路径");
    assert.equal(area.removed, true, "回退完成后必须移除临时节点");
    assert.equal(active.focused, 1, "必须把焦点还给原元素");
    assert.equal(selection.removedAll, 1, "先整体清空一次");
    assert.equal(selection.added.length, 2, "原选区的每个 range 都要还原");

    document.execCommand = () => false;
    await rejectsWith(
      () => clipboard.copyText("失败"),
      (error) => assert.equal(error.message, "复制失败"),
    );
    document.execCommand = () => true;
    document.activeElement = bodyEl;
    selection.rangeCount = 0;
    console.log("[cr1b] T10 passed (clipboard: modern API, execCommand fallback with focus/selection restore, failure)");
  }

  /* ================================================================
   * T11 cn 与格式化族
   * ============================================================== */
  {
    const merged = cn.cn("p-2 text-sm", ["p-4", { "font-bold": true, hidden: false }], null, undefined);
    assert.equal(merged.includes("p-4"), true);
    assert.equal(merged.includes("p-2"), false, "tailwind-merge 必须压掉冲突的同类工具类");
    assert.equal(merged.includes("font-bold"), true);
    assert.equal(merged.includes("hidden"), false);

    assert.equal(cn.countWords(""), 0);
    assert.equal(cn.countWords("<p>你好 world 123</p>"), 4, "汉字与英文/数字串分别计词");
    assert.equal(cn.countWords("&nbsp;雪&nbsp;落"), 2);
    assert.equal(cn.countWords("<div>a&amp;b</div>"), 2);

    assert.equal(cn.formatWords(12345), "1.2 万");
    assert.equal(cn.formatWords(120000), "12 万");
    assert.equal(cn.formatWords(999), "999");
    assert.equal(cn.formatWords(Number.NaN), "0");
    assert.equal(cn.formatNumber(1234567), "1,234,567");

    assert.equal(cn.formatRelativeTime(null), "—");
    assert.equal(cn.formatRelativeTime("not-a-date"), "—");
    assert.equal(cn.formatRelativeTime(new Date(Date.now() - 30_000).toISOString()), "刚刚");
    assert.match(cn.formatRelativeTime(new Date(Date.now() - 5 * 60_000).toISOString()), /^5 分钟前$/);
    assert.match(cn.formatRelativeTime(new Date(Date.now() - 3 * 3600_000).toISOString()), /^3 小时前$/);
    assert.match(cn.formatRelativeTime(new Date(Date.now() - 2 * 86_400_000).toISOString()), /^2 天前$/);

    const stamp = new Date(2026, 0, 2, 3, 4, 5);
    assert.equal(cn.formatDateTime(stamp.toISOString()), "2026/01/02 03:04");
    assert.equal(cn.formatDateTime(null), "—");
    assert.equal(cn.formatDateTime("nope"), "—");

    assert.equal(cn.truncate("一二三四五", 3), "一二三…");
    assert.equal(cn.truncate("短", 40), "短");
    assert.equal(cn.truncate("", 40), "");
    assert.equal(cn.truncate("😀😀😀", 2), "😀😀…", "按码点截断，代理对不得被劈开");

    assert.equal(cn.clamp(5, 0, 10), 5);
    assert.equal(cn.clamp(-1, 0, 10), 0);
    assert.equal(cn.clamp(99, 0, 10), 10);

    const started = Date.now();
    await cn.sleep(20);
    assert.ok(Date.now() - started >= 15, "sleep 必须真的等待");

    assert.equal(cn.stripHtml("<p>第一段</p><p>第二段<br>折行</p>"), "第一段\n第二段\n折行");
    assert.equal(cn.stripHtml("&lt;tag&gt; &amp; &quot;q&quot; &#39;s&#39;"), "<tag> & \"q\" 's'");
    assert.equal(cn.stripHtml("<p>a</p>\n\n\n\n<p>b</p>"), "a\n\nb", "连续空行压缩为一段");

    assert.equal(cn.estimateTokens(""), 0);
    assert.equal(cn.estimateTokens("夜雨"), Math.ceil(2 / 1.5 + 0 / 3.5));
    assert.equal(cn.estimateTokens("abcd夜"), Math.ceil(1 / 1.5 + 4 / 3.5));

    // uid：本地唯一 id，不得再用 Math.random（审计遗留）
    const tokens = new Set();
    for (let index = 0; index < 2000; index += 1) tokens.add(cn.uid());
    assert.equal(tokens.size, 2000, "2000 次生成必须零碰撞");
    const sample = cn.uid("nov");
    assert.match(sample, /^nov_[0-9a-z]{20}$/, "前缀 + 20 位小写字母数字");
    assert.equal(sample.includes("-"), false);
    const realRandom = Math.random;
    Math.random = () => {
      throw new Error("uid 不得依赖 Math.random");
    };
    try {
      assert.match(cn.uid(), /^[0-9a-z]{20}$/);
    } finally {
      Math.random = realRandom;
    }

    i18n.installLocaleBridge({ getLocale: () => "en", subscribe: () => () => undefined });
    assert.equal(cn.formatWords(12345), new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(12345));
    assert.equal(cn.formatWords(999), "999");
    assert.equal(cn.formatRelativeTime(new Date(Date.now() - 30_000).toISOString()), "just now");
    assert.equal(cn.formatRelativeTime(new Date(Date.now() - 5 * 60_000).toISOString()), "5 min ago");
    i18n.installLocaleBridge({ getLocale: () => "zh", subscribe: () => () => undefined });
    console.log("[cr1b] T11 passed (cn merge, countWords, formatters zh/en, truncate, stripHtml, estimateTokens, uid)");
  }

  /* ================================================================
   * T12 composedPath 与实体色调
   * ============================================================== */
  {
    const menu = new FakeEl();
    const option = new FakeEl();
    menu.children.push(option);

    assert.equal(composed.isInsideComposedPath({ composedPath: () => [option, menu], target: menu }, [menu]), true);
    assert.equal(composed.isInsideComposedPath({ composedPath: () => [option], target: menu }, [menu]), false);
    assert.equal(
      composed.isInsideComposedPath({ composedPath: () => [], target: option }, [menu]),
      true,
      "没有 composedPath 时回退到 contains",
    );
    assert.equal(composed.isInsideComposedPath({ composedPath: () => [], target: option }, []), false);
    assert.equal(composed.isInsideComposedPath({ composedPath: () => [], target: option }, [null, undefined]), false);

    assert.equal(entityTone.entityTone("character"), "border-purple-400/20 bg-purple-400/10 text-purple-700 dark:text-purple-300");
    assert.equal(entityTone.entityTone("world"), "border-emerald-400/20 bg-emerald-400/10 text-emerald-700 dark:text-emerald-300");
    assert.equal(entityTone.entityTone("location"), "border-sky-400/25 bg-sky-400/10 text-sky-800 dark:text-sky-200");
    assert.equal(entityTone.entityTone("foreshadow"), "border-amber-400/20 bg-amber-400/10 text-amber-700 dark:text-amber-300");
    assert.equal(entityTone.entityTone("chapter"), "border-blue-400/20 bg-blue-400/10 text-blue-700 dark:text-blue-300");
    assert.match(entityTone.entityTone("unknown-kind"), /indigo/, "未知类型必须有稳定默认色");
    console.log("[cr1b] T12 passed (composedPath with contains fallback, entity tones + default)");
  }

  /* ================================================================
   * T13 hooks 初值与 SSR 安全
   * ============================================================== */
  {
    // renderToString 会把 JSON 里的引号转义成实体，比较前先还原成原文
    const decodeMarkup = (html) =>
      html
        .replace(/^<pre>/, "")
        .replace(/<\/pre>$/, "")
        .replace(/&quot;/g, '"')
        .replace(/&#x27;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
    const renderValue = (useValue) => {
      const Probe = () => createElement("pre", null, JSON.stringify(useValue()) ?? "undefined");
      return decodeMarkup(renderToString(createElement(Probe)));
    };
    const ref = { current: null };

    assert.equal(renderValue(() => hooks.useDebouncedValue("初值", 50)), '"初值"');
    assert.equal(renderValue(() => hooks.useLocalStorageState("k", "init")), '["init",null]');
    assert.equal(renderValue(() => hooks.useMediaQuery("(min-width: 900px)")), "false");
    assert.equal(renderValue(() => hooks.useYanfieldPanelBounds(false)), "null");
    assert.equal(renderValue(() => hooks.useElementSize()), '[{"current":null},{"width":0,"height":0}]');
    assert.equal(renderValue(() => hooks.useResizePanel(240)), '{"width":240}');
    assert.equal(renderValue(() => hooks.useHotkeys({ "mod+s": () => undefined })), "undefined");
    assert.equal(renderValue(() => hooks.useOnClickOutside(ref, () => undefined)), "undefined");

    const breakpoints = JSON.parse(renderValue(() => hooks.usePanelBreakpoints(false)));
    assert.equal(breakpoints.width, 0);
    assert.equal(breakpoints.size, panelLayout.panelSize(0));
    assert.equal(breakpoints.compact, panelLayout.panelSize(0) === "compact");
    assert.equal(typeof breakpoints.isDesktop, "boolean");

    const apiState = JSON.parse(renderValue(() => api.useApi(null)));
    assert.equal(apiState.loading, false, "url 为 null 时不得进入 loading");
    assert.equal(apiState.error, null);

    const silent = console.error;
    console.error = () => undefined;
    let overlay;
    try {
      overlay = JSON.parse(renderValue(() => overlayMotion.useOverlayMotion(true, ref)));
    } finally {
      console.error = silent;
    }
    assert.equal(overlay.present, true);
    assert.equal(overlay.inert, false);
    assert.equal(overlay["data-yf-motion-state"], "open");
    assert.equal(renderValue(() => api.useDataChanged(() => undefined)), "undefined");
    console.log("[cr1b] T13 passed (hooks SSR initial values: debounce/storage/media/element/resize/hotkeys/overlay)");
  }

  /* ================================================================
   * T14 portal 回退与面板矩形
   * ============================================================== */
  {
    const detached = new FakeEl({ connected: false });
    portal.setYanfieldPortal(detached);
    assert.equal(portal.yanfieldPortal(), document.body, "未挂载的 portal 必须回落到 body");

    const host = new FakeEl({ rect: { left: 40, top: 12, width: 390, height: 844 } });
    const shadowRoot = new FakeShadowRoot(host);
    const inside = new FakeEl();
    inside.rootNode = shadowRoot;
    portal.setYanfieldPortal(inside);
    assert.equal(portal.yanfieldPortal(), inside);
    assert.equal(portal.yanfieldPanelElement(), host, "ShadowRoot 下取宿主元素");
    assert.deepEqual(portal.yanfieldPanelBounds(), { left: 40, top: 12, width: 390, height: 844 });

    host.rect = { left: 0, top: 0, width: 40, height: 40 };
    assert.equal(portal.yanfieldPanelBounds(), null, "过小的宿主视为折叠，不回退到窗口尺寸");

    portal.setYanfieldPortal(null);
    assert.equal(portal.yanfieldPortal(), document.body);
    assert.equal(portal.yanfieldPanelElement(), null, "body 自身不算面板");
    console.log("[cr1b] T14 passed (portal fallback to body, shadow host resolution, collapsed bounds)");
  }

  /* ================================================================
   * T15 会话快照 LRU
   * ============================================================== */
  {
    sessionCache.clearSessions();
    for (let index = 0; index < 12; index += 1) sessionCache.writeSession(`k${index}`, { index });
    assert.deepEqual(sessionCache.readSession("k0"), { index: 0 }, "12 条以内不淘汰");
    sessionCache.readSession("k0");
    sessionCache.writeSession("k12", { index: 12 });
    assert.equal(sessionCache.readSession("k1"), undefined, "超出上限先淘汰最久未用的那条");
    assert.deepEqual(sessionCache.readSession("k0"), { index: 0 }, "被触碰过的条目必须留下");

    sessionCache.writeSession("k0", { index: "覆盖" });
    assert.deepEqual(sessionCache.readSession("k0"), { index: "覆盖" });
    sessionCache.clearSessions();
    assert.equal(sessionCache.readSession("k0"), undefined);
    console.log("[cr1b] T15 passed (session cache LRU 12, touch-on-read, overwrite, clear)");
  }

  /* ================================================================
   * T16 主题
   * ============================================================== */
  {
    assert.equal(theme.THEME_KEY, "yanfield:theme");
    assert.equal(theme.UI_FONT_KEY, "yanfield:ui-font");
    assert.deepEqual(theme.UI_FONT_OPTIONS, ["standard", "large", "xlarge"]);

    mediaState.dark = false;
    localStorageStub.clear();
    assert.equal(theme.getStoredTheme(), "system", "缺省跟随系统");
    assert.equal(theme.resolveTheme("system"), "light");
    mediaState.dark = true;
    assert.equal(theme.resolveTheme("system"), "dark");
    assert.equal(theme.resolveTheme("light"), "light", "显式模式不受系统偏好影响");

    localStorageStub.setItem(theme.THEME_KEY, "dark");
    assert.equal(theme.getStoredTheme(), "dark");
    localStorageStub.setItem(theme.THEME_KEY, "sepia");
    assert.equal(theme.getStoredTheme(), "system", "非法值回落到 system");
    localStorageStub.setItem(theme.UI_FONT_KEY, "xlarge");
    assert.equal(theme.getStoredUiFont(), "xlarge");
    localStorageStub.setItem(theme.UI_FONT_KEY, "tiny");
    assert.equal(theme.getStoredUiFont(), "standard");

    const rootEl = new FakeEl({ tag: "html" });
    theme.setThemeRoots([rootEl]);
    theme.applyTheme("dark");
    assert.equal(rootEl.dataset.theme, "dark");
    assert.equal(rootEl.style.colorScheme, "dark");
    assert.equal(localStorageStub.getItem(theme.THEME_KEY), "dark", "applyTheme 默认落盘");
    theme.applyTheme("light", false);
    assert.equal(localStorageStub.getItem(theme.THEME_KEY), "dark", "persist=false 不落盘");

    theme.applyUiFont("large");
    assert.equal(rootEl.dataset.uiFont, "large");
    assert.equal(localStorageStub.getItem(theme.UI_FONT_KEY), "large");
    theme.applyUiFont("standard", false);
    assert.equal("uiFont" in rootEl.dataset, false, "standard 档位删除属性而不是写值");

    theme.applySurfaceDataset("motion", "reduced");
    assert.equal(rootEl.dataset.motion, "reduced");
    theme.applySurfaceDataset("motion", null);
    assert.equal("motion" in rootEl.dataset, false);

    assert.equal(theme.readSurfaceTheme(), "light", "先看节点上已落地的主题标记");

    document.body.attributes.clear();
    document.body.className = "";
    documentElement.className = "";
    document.body.setAttribute("data-ds-dark-theme");
    assert.equal(theme.systemPrefersDark(), true, "宿主深色标记优先于操作系统配色");
    document.body.attributes.clear();
    document.body.setAttribute("data-ds-light-theme");
    assert.equal(theme.systemPrefersDark(), false);
    document.body.attributes.clear();
    document.body.className = "app dark";
    assert.equal(theme.systemPrefersDark(), true);
    document.body.className = "app light";
    assert.equal(theme.systemPrefersDark(), false);
    document.body.className = "";
    mediaState.dark = true;
    assert.equal(theme.systemPrefersDark(), true, "没有任何标记时回落到 prefers-color-scheme");
    mediaState.dark = false;

    const overlayCalls = [];
    windowStub.yanfieldDesktop = {
      desktopTitlebarMode: "overlay",
      setTitleBarOverlay: async (options) => {
        overlayCalls.push(options);
        return undefined;
      },
    };
    computedStyles.set(rootEl, new Map([["--surface", "#112233"], ["--ink", "rgba(10, 20, 30, 1)"]]));
    theme.syncDesktopTitleBarOverlay("dark");
    assert.equal(overlayCalls.length, 1);
    assert.equal(overlayCalls[0].color, "#112233");
    assert.equal(overlayCalls[0].symbolColor, "#0a141e", "rgba 必须归一成 hex");
    assert.equal(overlayCalls[0].height, 44);

    windowStub.yanfieldDesktop = { desktopTitlebarMode: "native" };
    theme.syncDesktopTitleBarOverlay("dark");
    assert.equal(overlayCalls.length, 1, "native 标题栏模式不得调用 overlay 接口");
    delete windowStub.yanfieldDesktop;

    const barCalls = [];
    windowStub.YFNativeInsets = { setSystemBarsAppearance: (light, background) => barCalls.push({ light, background }) };
    theme.syncNativeSystemBars("light");
    assert.deepEqual(barCalls[0], { light: true, background: "#112233" });
    delete windowStub.YFNativeInsets;

    assert.match(theme.THEME_SCRIPT, /yanfield:theme/);
    assert.match(theme.THEME_SCRIPT, /colorScheme/);
    assert.match(theme.THEME_SCRIPT, /prefers-color-scheme: dark/);

    theme.setThemeRoots([]);
    console.log("[cr1b] T16 passed (theme resolve/storage/apply, font tiers, host preference, titlebar + system bars)");
  }

  console.log("[cr1b] ALL GROUPS PASSED");
} catch (error) {
  console.error("[cr1b] FAILED:", error);
  process.exitCode = 1;
} finally {
  defineGlobal("fetch", realFetch);
  delete globalThis.__YANFIELD_MOBILE__;
  fs.rmSync(bundleDir, { recursive: true, force: true });
}
