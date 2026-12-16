/**
 * 洁净室 Phase CR-5b 契约测试（test-first）：锁定书架、作品概览、设定卡片与档案 UI 的公开行为。
 *
 * V1 纯工具与流式抽取：library/types 常量与 editorHref、library/utils 过滤排序与下载参数、
 *    archives/extract 的 SSE 流解析、错误分支与中止处理。
 * V2 导出完整性 / 浏览器边界 / SSR 冒烟：27 个模块关键导出名、0 node:* 导入、
 *    renderToStaticMarkup 渲染 LibraryPage、书架工具条、作品卡片与网格、封面选择、
 *    概览分区、资料卡文档、资料预览、关系编辑器、档案编辑器内联态与档案详情。
 *
 * 纯 node:assert + esbuild 打包，零外网、零真实 DOM。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const readText = (rel) => fs.readFileSync(abs(rel), "utf8");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr5b-"));
const outFile = path.join(tmpDir, "bundle.mjs");

const TARGET_FILES = [
  "src/yanfield/app/library/page.tsx",
  "src/yanfield/app/novel/[novelId]/page.tsx",
  "src/yanfield/app/novel/[novelId]/archives/page.tsx",
  "src/yanfield/app/novel/[novelId]/bible/page.tsx",
  "src/yanfield/app/novel/[novelId]/outline/page.tsx",
  "src/yanfield/app/editor/[novelId]/layout.tsx",
  "src/yanfield/app/editor/[novelId]/loading.tsx",
  "src/yanfield/app/editor/[novelId]/page.tsx",
  "src/yanfield/components/library/types.ts",
  "src/yanfield/components/library/utils.ts",
  "src/yanfield/components/library/CoverPicker.tsx",
  "src/yanfield/components/library/LibraryToolbar.tsx",
  "src/yanfield/components/library/NovelCard.tsx",
  "src/yanfield/components/library/NovelGrid.tsx",
  "src/yanfield/components/library/CreateNovelDialog.tsx",
  "src/yanfield/components/library/EditNovelDialog.tsx",
  "src/yanfield/components/library/OverviewSections.tsx",
  "src/yanfield/components/cards/CardEditorDocument.tsx",
  "src/yanfield/components/cards/MaterialPreview.tsx",
  "src/yanfield/components/cards/RelationsEditor.tsx",
  "src/yanfield/components/cards/CharacterEditor.tsx",
  "src/yanfield/components/cards/WorldEditor.tsx",
  "src/yanfield/components/cards/LocationEditor.tsx",
  "src/yanfield/components/cards/ForeshadowEditor.tsx",
  "src/yanfield/components/archives/extract.ts",
  "src/yanfield/components/archives/ArchiveEditor.tsx",
  "src/yanfield/components/archives/ArchiveDetail.tsx",
];

/* ------------------------------ 打包 ------------------------------ */
const entrySource = [
  `export * as libTypes from "./src/yanfield/components/library/types.ts";`,
  `export * as libUtils from "./src/yanfield/components/library/utils.ts";`,
  `export * as extractMod from "./src/yanfield/components/archives/extract.ts";`,
  `export * as libPage from "./src/yanfield/app/library/page.tsx";`,
  `export * as novelPage from "./src/yanfield/app/novel/[novelId]/page.tsx";`,
  `export * as archivesPage from "./src/yanfield/app/novel/[novelId]/archives/page.tsx";`,
  `export * as biblePage from "./src/yanfield/app/novel/[novelId]/bible/page.tsx";`,
  `export * as outlinePage from "./src/yanfield/app/novel/[novelId]/outline/page.tsx";`,
  `export * as editorLayout from "./src/yanfield/app/editor/[novelId]/layout.tsx";`,
  `export * as editorLoading from "./src/yanfield/app/editor/[novelId]/loading.tsx";`,
  `export * as editorPage from "./src/yanfield/app/editor/[novelId]/page.tsx";`,
  `export * as coverPicker from "./src/yanfield/components/library/CoverPicker.tsx";`,
  `export * as toolbar from "./src/yanfield/components/library/LibraryToolbar.tsx";`,
  `export * as novelCard from "./src/yanfield/components/library/NovelCard.tsx";`,
  `export * as novelGrid from "./src/yanfield/components/library/NovelGrid.tsx";`,
  `export * as createDialog from "./src/yanfield/components/library/CreateNovelDialog.tsx";`,
  `export * as editDialog from "./src/yanfield/components/library/EditNovelDialog.tsx";`,
  `export * as overview from "./src/yanfield/components/library/OverviewSections.tsx";`,
  `export * as cardDoc from "./src/yanfield/components/cards/CardEditorDocument.tsx";`,
  `export * as materialPreview from "./src/yanfield/components/cards/MaterialPreview.tsx";`,
  `export * as relationsEditor from "./src/yanfield/components/cards/RelationsEditor.tsx";`,
  `export * as characterEditor from "./src/yanfield/components/cards/CharacterEditor.tsx";`,
  `export * as worldEditor from "./src/yanfield/components/cards/WorldEditor.tsx";`,
  `export * as locationEditor from "./src/yanfield/components/cards/LocationEditor.tsx";`,
  `export * as foreshadowEditor from "./src/yanfield/components/cards/ForeshadowEditor.tsx";`,
  `export * as archiveEditor from "./src/yanfield/components/archives/ArchiveEditor.tsx";`,
  `export * as archiveDetail from "./src/yanfield/components/archives/ArchiveDetail.tsx";`,
  `export * as kit from "./src/yanfield/components/ui/kit.tsx";`,
  `export * as editorNav from "./src/yanfield/lib/editor/navigation.tsx";`,
  `export * as React from "react";`,
  `export { renderToStaticMarkup } from "react-dom/server";`,
].join("\n");

await esbuild.build({
  stdin: { contents: entrySource, resolveDir: root, loader: "tsx", sourcefile: "cr5b-entry.tsx" },
  outfile: outFile,
  bundle: true,
  platform: "node",
  format: "esm",
  jsx: "automatic",
  target: "node22",
  loader: { ".css": "empty" },
  external: ["node:sqlite"],
  alias: {
    "@": abs("src/yanfield"),
    "next/link": abs("client/shims/link.tsx"),
    "next/navigation": abs("client/shims/navigation.ts"),
    "next/server": abs("src/shims/next-server.ts"),
  },
  plugins: [{
    name: "root-package-json",
    setup(build) {
      build.onResolve({ filter: /^@\/package\.json$/ }, () => ({ path: abs("package.json") }));
    },
  }],
  banner: {
    js: 'import { createRequire as __yfCreateRequire } from "node:module"; const require = __yfCreateRequire(import.meta.url);',
  },
  logLevel: "silent",
});

const mod = await import(pathToFileURL(outFile).href);
const {
  libTypes, libUtils, extractMod, libPage, novelPage, archivesPage, biblePage, outlinePage,
  editorLayout, editorLoading, editorPage, coverPicker, toolbar, novelCard, novelGrid, editorNav,
  createDialog, editDialog, overview, cardDoc, materialPreview, relationsEditor, characterEditor,
  worldEditor, locationEditor, foreshadowEditor, archiveEditor, archiveDetail, kit, React, renderToStaticMarkup,
} = mod;

const h = React.createElement;
const render = (element) => renderToStaticMarkup(element);
const renderInToast = (element) => render(h(kit.ToastProvider, null, element));

/* ================================================================
 * V1. 纯工具与流式抽取
 * ================================================================ */
{
  // ---- types ----
  assert.equal(libTypes.GENRE_ALL, "all");
  assert.deepEqual(libTypes.SORT_OPTIONS.map((option) => option.value), ["recent", "created", "words", "title"]);
  assert.equal(libTypes.editorHref("n1"), "/editor/n1");
  assert.equal(libTypes.editorHref("n1", "c9"), "/editor/n1?chapterId=c9");
  assert.equal(libTypes.editorHref("n1", null), "/editor/n1");

  // ---- filterAndSortNovels ----
  const makeNovel = (overrides) => ({
    id: "n", title: "T", subtitle: "", author: "", genre: "玄幻", tags: [], synopsis: "",
    coverKey: "ink", status: "draft", wordGoal: 0, targetChapters: 0, styleGuide: "", pov: "",
    forbiddenWords: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    lastOpenedAt: null, volumeCount: 0, chapterCount: 0, wordCount: 0, doneChapters: 0, lastChapterId: null,
    ...overrides,
  });
  const novels = [
    makeNovel({ id: "a", title: "Starfall", subtitle: "Night Tide", genre: "科幻", synopsis: "远航星海", wordCount: 300, createdAt: "2026-01-03T00:00:00.000Z", updatedAt: "2026-01-05T00:00:00.000Z", lastOpenedAt: "2026-01-01T00:00:00.000Z" }),
    makeNovel({ id: "b", title: "Alpha Road", subtitle: "", genre: "玄幻", synopsis: "江湖行记", wordCount: 900, createdAt: "2026-01-04T00:00:00.000Z", updatedAt: "2026-01-04T00:00:00.000Z", lastOpenedAt: "2026-02-01T00:00:00.000Z" }),
    makeNovel({ id: "c", title: "Beta", subtitle: "副题", genre: "科幻", synopsis: "冒险故事", wordCount: 100, createdAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-06T00:00:00.000Z", lastOpenedAt: null }),
  ];

  assert.deepEqual(
    libUtils.filterAndSortNovels(novels, { search: "", genre: "all", sort: "recent" }).map((item) => item.id),
    ["b", "c", "a"],
    "最近排序优先 lastOpenedAt，缺失时回退 updatedAt",
  );
  assert.deepEqual(
    libUtils.filterAndSortNovels(novels, { search: "", genre: "all", sort: "created" }).map((item) => item.id),
    ["b", "a", "c"],
  );
  assert.deepEqual(
    libUtils.filterAndSortNovels(novels, { search: "", genre: "all", sort: "words" }).map((item) => item.id),
    ["b", "a", "c"],
  );
  assert.deepEqual(
    libUtils.filterAndSortNovels(novels, { search: "", genre: "all", sort: "title" }).map((item) => item.id),
    ["b", "c", "a"],
    "书名排序按 zh-CN 升序",
  );
  assert.deepEqual(
    libUtils.filterAndSortNovels(novels, { search: "", genre: "科幻", sort: "recent" }).map((item) => item.id),
    ["c", "a"],
  );
  assert.deepEqual(
    libUtils.filterAndSortNovels(novels, { search: "  STAR  ", genre: "all", sort: "recent" }).map((item) => item.id),
    ["a"],
    "关键词大小写不敏感并匹配标题",
  );
  assert.deepEqual(
    libUtils.filterAndSortNovels(novels, { search: "冒险", genre: "all", sort: "recent" }).map((item) => item.id),
    ["c"],
    "关键词匹配简介与类型",
  );
  assert.deepEqual(
    libUtils.filterAndSortNovels(novels, { search: "night tide", genre: "科幻", sort: "recent" }).map((item) => item.id),
    ["a"],
    "关键词匹配副标题",
  );
  assert.deepEqual(
    libUtils.filterAndSortNovels(novels, { search: "", genre: "all", sort: "unknown" }).map((item) => item.id),
    ["b", "c", "a"],
    "未知排序回退为最近更新",
  );
  assert.deepEqual(libUtils.filterAndSortNovels(novels, { search: "", genre: "all", sort: "recent" }) !== novels, true);
  assert.equal(typeof libUtils.downloadNovelExport, "function");
  assert.equal(typeof libUtils.downloadNovelEpub, "function");

  // ---- downloadNovelExport：参数拼装与临时锚点 ----
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const captured = { created: null, appended: null, clicked: false, removed: false };
  const fakeElement = {
    tagName: "A", href: "", rel: "", download: "",
    click() { captured.clicked = true; },
    remove() { captured.removed = true; },
  };
  globalThis.document = {
    createElement(tag) { captured.created = tag; return fakeElement; },
    body: { appendChild(node) { captured.appended = node; } },
  };
  try {
    libUtils.downloadNovelExport("n 1", { format: "txt", scope: "chapter", id: "c/2" });
    assert.equal(captured.created, "a");
    assert.match(String(fakeElement.href), /\/api\/export\/n%201\?/);
    assert.match(String(fakeElement.href), /format=txt/);
    assert.match(String(fakeElement.href), /scope=chapter/);
    assert.match(String(fakeElement.href), /id=c%2F2/);
    assert.equal(fakeElement.rel, "noopener");
    assert.equal(captured.appended, fakeElement);
    assert.equal(captured.clicked, true);
    assert.equal(captured.removed, true);

    captured.created = null;
    fakeElement.href = "";
    fakeElement.rel = "";
    libUtils.downloadNovelExport("n2");
    assert.match(String(fakeElement.href), /format=md/);
    assert.match(String(fakeElement.href), /scope=book/);
    assert.doesNotMatch(String(fakeElement.href), /id=/);
  } finally {
    globalThis.document = originalDocument;
  }

  // ---- downloadNovelEpub：查询参数与下载文件名 ----
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  let epubUrl = "";
  let revoked = false;
  captured.created = null;
  captured.clicked = false;
  globalThis.document = {
    createElement() { return fakeElement; },
    body: { appendChild() {}, appendChildRaw() {} },
    querySelector() { return null; },
    getRootNode() { return { host: null }; },
  };
  // yanfieldPortal() 在未注册挂载点时回退 document.body
  globalThis.document.body.appendChild = () => {};
  globalThis.window = { setTimeout: (callback) => { callback(); return 0; } };
  URL.createObjectURL = () => "blob:mock-epub";
  URL.revokeObjectURL = () => { revoked = true; };
  globalThis.fetch = async (input) => {
    epubUrl = String(input);
    return {
      ok: true,
      headers: { get: () => null },
      blob: async () => new Blob(["x"]),
    };
  };
  try {
    await libUtils.downloadNovelEpub("n1", { scope: "book", locale: "en", language: "zh", id: "v1", from: "c1", to: "c2" });
    assert.match(epubUrl, /\/api\/export\/n1\?/);
    for (const fragment of ["format=epub", "scope=book", "locale=en", "language=zh", "id=v1", "from=c1", "to=c2"]) {
      assert.ok(epubUrl.includes(fragment), `EPUB 导出缺少参数 ${fragment}：${epubUrl}`);
    }
    assert.equal(fakeElement.download, "yanfield.epub");
    assert.equal(fakeElement.href, "blob:mock-epub");
    assert.equal(captured.clicked, true);
    assert.equal(revoked, true);

    epubUrl = "";
    await libUtils.downloadNovelEpub("n2");
    assert.match(epubUrl, /format=epub/);
    assert.match(epubUrl, /scope=book/);
    assert.match(epubUrl, /language=und/);
    assert.match(epubUrl, /locale=(zh|en)/);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  }

  // ---- extractChapterArchive：SSE 流解析与错误分支 ----
  const { extractChapterArchive } = extractMod;
  const originalFetch2 = globalThis.fetch;
  const sseEncoder = new TextEncoder();
  const makeSseResponse = (chunks, init = {}) => {
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(sseEncoder.encode(chunk));
        controller.close();
      },
    });
    return { ok: true, status: 200, body: stream, ...init };
  };
  const archivePayload = {
    id: "a1", novelId: "n1", chapterId: "c1", chapterTitle: "第一章", orderIndex: 1,
    chapterSummary: "摘要", characterStates: [], settingStates: [], ledger: [], timeline: [],
    foreshadows: [], conflicts: [], status: "fresh", sourceWordCount: 1200,
    generatedBy: "ai", model: "demo", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  };
  let lastCall = null;
  try {
    // 1) 成功流：分块到达、噪声行、[DONE]、被中断的保存事件跨块
    const eventLine = `data: ${JSON.stringify({
      type: "action",
      action: { type: "save-archive", payload: { archive: archivePayload, preservedManual: true, newConflicts: 3 } },
    })}\n\n`;
    const streamChunks = [
      ": keep-alive\n\n",
      "data: not-json\n\n",
      'data: {"type":"token","text":"正在提取"}\n\n',
      eventLine.slice(0, 30),
      eventLine.slice(30),
      `data: ${JSON.stringify({ type: "error", message: "ignored-after-archive" })}\n\n`,
      "data: [DONE]\n\n",
    ];
    // 注意：同一流里 error 事件会后置覆盖 streamError，因此单独拆成功场景：最近一个 error 会让最终返回失败
    // 先验证成功场景（不含 error 事件）
    const cleanChunks = [": keep-alive\n\n", "data: not-json\n\n", 'data: {"type":"token","text":"正在提取"}\n\n', eventLine.slice(0, 30), eventLine.slice(30), "data: [DONE]\n\n"];
    globalThis.fetch = async (input, init) => {
      lastCall = { input: String(input), init };
      return makeSseResponse(cleanChunks);
    };
    const okResult = await extractChapterArchive({ novelId: "n1", chapterId: "c1", profileId: "p1", model: "m1" });
    assert.equal(okResult.ok, true);
    assert.deepEqual(okResult.archive, archivePayload);
    assert.equal(okResult.preservedManual, true);
    assert.equal(okResult.newConflicts, 3);
    assert.match(lastCall.input, /\/api\/ai\/archives\/extract$/);
    assert.equal(lastCall.init.method, "POST");
    assert.equal(lastCall.init.headers.get("content-type"), "application/json");
    const sentBody = JSON.parse(lastCall.init.body);
    assert.deepEqual(sentBody, { novelId: "n1", chapterId: "c1", profileId: "p1", model: "m1" });

    // 2) 可选参数缺省时不发送对应字段
    globalThis.fetch = async (input, init) => {
      lastCall = { input: String(input), init };
      return makeSseResponse(cleanChunks);
    };
    await extractChapterArchive({ novelId: "n1", chapterId: "c1" });
    assert.deepEqual(JSON.parse(lastCall.init.body), { novelId: "n1", chapterId: "c1" });

    // 2b) 流中出现 error 事件：优先返回错误
    globalThis.fetch = async () => makeSseResponse(streamChunks);
    const streamErrResult = await extractChapterArchive({ novelId: "n1", chapterId: "c1" });
    assert.equal(streamErrResult.ok, false);
    assert.equal(streamErrResult.error, "ignored-after-archive");

    // 3) 流结束未收到 archive
    globalThis.fetch = async () => makeSseResponse(["data: [DONE]\n\n"]);
    const noArchive = await extractChapterArchive({ novelId: "n1", chapterId: "c1" });
    assert.equal(noArchive.ok, false);
    assert.match(noArchive.error, /没有收到档案结果/);

    // 4) HTTP 错误且响应体带 error
    globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: "章节无效" }) });
    const badRequest = await extractChapterArchive({ novelId: "n1", chapterId: "c1" });
    assert.equal(badRequest.ok, false);
    assert.equal(badRequest.error, "章节无效");

    // 5) HTTP 错误但响应体不是 JSON：保留状态码
    globalThis.fetch = async () => ({ ok: false, status: 502, json: async () => { throw new Error("not json"); } });
    const badGateway = await extractChapterArchive({ novelId: "n1", chapterId: "c1" });
    assert.equal(badGateway.ok, false);
    assert.equal(badGateway.error, "提取失败（HTTP 502）");

    // 6) 响应无 body
    globalThis.fetch = async () => ({ ok: true, status: 200, body: null });
    const noBody = await extractChapterArchive({ novelId: "n1", chapterId: "c1" });
    assert.equal(noBody.ok, false);
    assert.match(noBody.error, /不支持流式响应/);

    // 7) 网络异常
    globalThis.fetch = async () => { throw new Error("连接断开"); };
    const netErr = await extractChapterArchive({ novelId: "n1", chapterId: "c1" });
    assert.equal(netErr.ok, false);
    assert.equal(netErr.error, "连接断开");

    // 8) AbortError → 已中止
    globalThis.fetch = async () => { throw new DOMException("aborted", "AbortError"); };
    const aborted = await extractChapterArchive({ novelId: "n1", chapterId: "c1" });
    assert.equal(aborted.ok, false);
    assert.equal(aborted.error, "已中止");

    // 9) 读取流中途抛错
    const brokenStream = new ReadableStream({
      start(controller) {
        controller.error(new Error("stream broke"));
      },
    });
    globalThis.fetch = async () => ({ ok: true, status: 200, body: brokenStream });
    const readErr = await extractChapterArchive({ novelId: "n1", chapterId: "c1" });
    assert.equal(readErr.ok, false);
    assert.equal(readErr.error, "stream broke");
  } finally {
    globalThis.fetch = originalFetch2;
  }
}

/* ================================================================
 * V2. 导出完整性 + 浏览器边界 + SSR 冒烟
 * ================================================================ */
{
  // ---- 0 node:* 导入 ----
  for (const rel of TARGET_FILES) {
    const source = readText(rel);
    assert.doesNotMatch(source, /from\s+["']node:|require\(\s*["']node:|import\(\s*["']node:/, `${rel} 不得引入 node:* 模块`);
  }

  // ---- 公开导出完整性 ----
  const expectedFunctions = [
    [libPage, "default"],
    [novelPage, "default"],
    [archivesPage, "default"],
    [biblePage, "default"],
    [outlinePage, "default"],
    [editorLayout, "default"],
    [editorLoading, "default"],
    [editorPage, "default"],
    [coverPicker, "CoverPicker"],
    [toolbar, "LibraryToolbar"],
    [novelCard, "NovelCard"],
    [novelGrid, "NovelGrid"],
    [novelGrid, "NovelGridSkeleton"],
    [createDialog, "CreateNovelDialog"],
    [editDialog, "EditNovelDialog"],
    [overview, "OverviewStats"],
    [overview, "ContinueWritingCard"],
    [overview, "VolumeProgressCard"],
    [overview, "RecentChaptersCard"],
    [overview, "QuickLinks"],
    [cardDoc, "CardEditorDocument"],
    [cardDoc, "CardEditorHero"],
    [cardDoc, "CardEditorSection"],
    [materialPreview, "MaterialPreview"],
    [relationsEditor, "RelationsEditor"],
    [characterEditor, "CharacterEditor"],
    [worldEditor, "WorldEditor"],
    [locationEditor, "LocationEditor"],
    [foreshadowEditor, "ForeshadowEditor"],
    [archiveEditor, "ArchiveEditor"],
    [archiveDetail, "ArchiveDetail"],
  ];
  for (const [namespace, name] of expectedFunctions) {
    assert.equal(typeof namespace[name], "function", `缺少导出 ${name}`);
  }

  // ---- 页面 SSR：书架与作品概览 ----
  const libHtml = renderInToast(h(editorNav.EditorSaveGuardProvider, null, h(libPage.default)));
  assert.match(libHtml, /我的书架/);
  assert.match(libHtml, /data-yf-import-entry="library"/, "必须保留导入书稿入口选择器");
  assert.match(libHtml, /新建作品/);

  const novelHtml = renderInToast(h(novelPage.default));
  assert.match(novelHtml, /作品不存在或已被删除/);

  // ---- 路由壳与编辑器布局 ----
  const layoutHtml = render(h(editorLayout.default, null, h("p", null, "布局子节点")));
  assert.match(layoutHtml, /h-\[100dvh\]/);
  assert.match(layoutHtml, /布局子节点/);
  assert.equal(typeof editorLoading.default, "function");
  assert.equal(typeof editorPage.default, "function");

  // ---- 书架工具栏 ----
  const toolbarHtml = render(h(toolbar.LibraryToolbar, {
    search: "星",
    onSearchChange: () => undefined,
    genre: "all",
    onGenreChange: () => undefined,
    sort: "recent",
    onSortChange: () => undefined,
    count: 3,
  }));
  assert.match(toolbarHtml, /placeholder="搜索书名或简介…"/);
  assert.match(toolbarHtml, /aria-label="搜索作品"/);
  assert.match(toolbarHtml, /全部类型/);
  assert.match(toolbarHtml, /最近更新/);
  assert.match(toolbarHtml, /共 3 部/);

  // ---- 封面选择器 ----
  const coverHtml = render(h(coverPicker.CoverPicker, { value: "ink", onChange: () => undefined }));
  assert.match(coverHtml, /<fieldset/);
  assert.match(coverHtml, /封面底色/);
  assert.match(coverHtml, /aria-pressed="true"/);
  assert.match(coverHtml, /aria-label="封面起始色"/);
  assert.match(coverHtml, /aria-label="封面结束色"/);
  assert.match(coverHtml, /自定义/);
  assert.match(coverHtml, /起始/);
  assert.match(coverHtml, /结束/);

  // ---- 作品卡片与网格 ----
  const sampleNovel = {
    id: "n1",
    title: "更漏亭",
    subtitle: "长夜未央",
    author: "测试",
    genre: "悬疑",
    tags: [],
    synopsis: "铜壶滴漏，灯影未歇。",
    coverKey: "ink",
    status: "draft",
    wordGoal: 200000,
    targetChapters: 30,
    styleGuide: "",
    pov: "",
    forbiddenWords: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-03T00:00:00.000Z",
    lastOpenedAt: null,
    volumeCount: 2,
    chapterCount: 5,
    wordCount: 1234,
    doneChapters: 1,
    lastChapterId: "c5",
  };
  const cardHtml = renderInToast(h(novelCard.NovelCard, {
    novel: sampleNovel,
    onDelete: () => undefined,
    onEdit: () => undefined,
  }));
  assert.match(cardHtml, /<article/);
  assert.match(cardHtml, /更漏亭/);
  assert.match(cardHtml, /长夜未央/);
  assert.match(cardHtml, /铜壶滴漏/);
  assert.match(cardHtml, /href="\/novel\/n1"/);
  assert.match(cardHtml, /aria-label="更多操作"/);
  assert.match(cardHtml, /2 卷 · 5 章/);

  const gridHtml = renderInToast(h(novelGrid.NovelGrid, {
    items: [sampleNovel, { ...sampleNovel, id: "n2", title: "第二部" }],
    onDelete: () => undefined,
  }));
  assert.equal((gridHtml.match(/<article/g) ?? []).length, 2, "网格应为每部作品渲染一张卡");
  assert.match(gridHtml, /第二部/);

  const skeletonHtml = render(h(novelGrid.NovelGridSkeleton, { count: 2 }));
  assert.equal((skeletonHtml.match(/skeleton-shimmer/g) ?? []).length, 8, "每张骨架卡 4 条占位");
  assert.match(render(h(novelGrid.NovelGridSkeleton)), /skeleton-shimmer/);

  // ---- 新建/编辑作品弹窗：SSR 阶段不挂载门户 ----
  const createHtml = render(h(createDialog.CreateNovelDialog, { open: true, onClose: () => undefined, onCreated: () => undefined }));
  assert.equal(createHtml, "", "弹窗依赖客户端挂载，SSR 不渲染");
  const editHtml = render(h(editDialog.EditNovelDialog, { open: true, novel: sampleNovel, onClose: () => undefined, onSaved: () => undefined }));
  assert.equal(editHtml, "");

  // ---- 概览分区 ----
  const statsHtml = render(h(overview.OverviewStats, {
    totalWords: 24000, chapterCount: 4, doneChapters: 2, volumeCount: 2, archiveCount: 3, archiveRate: 75, todayWords: 1200,
  }));
  assert.match(statsHtml, /总字数/);
  assert.match(statsHtml, /章节数/);
  assert.match(statsHtml, /已完稿/);
  assert.match(statsHtml, /故事档案/);
  assert.match(statsHtml, /50% 完稿率/);
  assert.match(statsHtml, /3 \/ 4 章有档案/);
  assert.match(statsHtml, /2.4 万/);

  const continueEmpty = render(h(overview.ContinueWritingCard, { editorHref: "/editor/n1", lastChapter: null, todayWords: 0 }));
  assert.match(continueEmpty, /继续写作/);
  assert.match(continueEmpty, /从第一章开始/);
  assert.match(continueEmpty, /href="\/editor\/n1"/);
  const chapterEntry = {
    volumeTitle: "第一卷 · 雾港",
    chapter: {
      id: "c1", novelId: "n1", volumeId: "v1", title: "第一章 更漏", orderIndex: 0,
      content: "", summary: "", status: "draft", wordCount: 800, updatedAt: "2026-01-03T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  };
  const continueLast = render(h(overview.ContinueWritingCard, { editorHref: "/editor/n1?chapterId=c1", lastChapter: chapterEntry, todayWords: 500 }));
  assert.match(continueLast, /第一章 更漏/);
  assert.match(continueLast, /第一卷 · 雾港/);
  assert.match(continueLast, /今日已写 500 字/);

  const volumeHtml = render(h(overview.VolumeProgressCard, {
    volumes: [{ id: "v1", title: "第一卷 · 雾港", chapters: [chapterEntry.chapter, { ...chapterEntry.chapter, id: "c2", status: "done" }] }],
    looseChapters: [{ ...chapterEntry.chapter, id: "c3", title: "番外" }],
    editorBase: "/editor/n1",
  }));
  assert.match(volumeHtml, /卷进度/);
  assert.match(volumeHtml, /第一卷 · 雾港/);
  assert.match(volumeHtml, /1\/2 章/);
  assert.match(volumeHtml, /未分卷章节/);
  assert.match(volumeHtml, /番外/);
  assert.match(render(h(overview.VolumeProgressCard, { volumes: [], looseChapters: [], editorBase: "/editor/n1" })), /还没有分卷/);

  const recentHtml = render(h(overview.RecentChaptersCard, { chapters: [chapterEntry], editorBase: "/editor/n1" }));
  assert.match(recentHtml, /最近章节/);
  assert.match(recentHtml, /第一章 更漏/);
  assert.match(recentHtml, /href="\/editor\/n1\?chapterId=c1"/);
  assert.match(render(h(overview.RecentChaptersCard, { chapters: [], editorBase: "/editor/n1" })), /还没有章节/);

  const quickHtml = render(h(overview.QuickLinks, { novelId: "n1" }));
  for (const title of ["章纲", "设定", "档案", "宇宙与资产", "审阅与试读", "剧情沙盘", "写作"]) {
    assert.ok(quickHtml.includes(title), `快捷入口缺 ${title}`);
  }
  assert.match(quickHtml, /href="\/editor\/n1\?tab=outline"/);
  assert.match(quickHtml, /href="\/editor\/n1\?tab=relations&amp;universe=1"|href="\/editor\/n1\?tab=relations&universe=1"/);

  // ---- 资料卡文档 ----
  const docHtml = render(h(cardDoc.CardEditorDocument, null,
    h(cardDoc.CardEditorHero, {
      kind: "角色", value: "陆知白", onChange: () => undefined, subtitle: "配角 · 账房先生",
      actions: h("button", { type: "button" }, "AI 助手"),
    }),
    h(cardDoc.CardEditorSection, { title: "基本信息", hint: "提示" }, h("p", { "data-field": "basic" }, "基础字段内容")),
    h(cardDoc.CardEditorSection, { title: "关系" }, h("p", { "data-field": "links" }, "关系字段内容")),
  ));
  assert.match(docHtml, /card-document/);
  assert.match(docHtml, /role="tablist"/);
  assert.match(docHtml, /资料编辑分类/);
  assert.match(docHtml, /role="tab"/);
  assert.match(docHtml, /角色 \/ 资料档案/);
  assert.match(docHtml, /value="陆知白"/);
  assert.match(docHtml, /配角 · 账房先生/);
  assert.match(docHtml, /基础字段内容/);
  assert.doesNotMatch(docHtml, /关系字段内容/, "默认只展示内容分类下的字段");
  assert.match(docHtml, /关联与标签/);
  assert.match(docHtml, /data-field="basic"/);

  // ---- 资料预览 ----
  const previewCharacter = render(h(materialPreview.MaterialPreview, {
    kind: "character",
    fields: { name: "陆知白", identity: "账房先生", role: "supporting", gender: "男", age: "三十", tags: ["守夜", "账簿"], personality: "沉稳寡言" },
  }));
  assert.match(previewCharacter, /data-testid="material-preview"/);
  assert.match(previewCharacter, /陆知白/);
  assert.match(previewCharacter, /账房先生/);
  assert.match(previewCharacter, /沉稳寡言/);
  assert.match(previewCharacter, /守夜/);
  const previewWorld = render(h(materialPreview.MaterialPreview, { kind: "world", fields: { title: "滴漏", summary: "亭中铜壶记时辰", tags: [] } }));
  assert.match(previewWorld, /滴漏/);
  assert.match(previewWorld, /亭中铜壶记时辰/);
  const previewLocation = render(h(materialPreview.MaterialPreview, { kind: "location", fields: { name: "更漏亭", summary: "檐下铜壶", importance: "high" } }));
  assert.match(previewLocation, /更漏亭/);
  assert.match(previewLocation, /檐下铜壶/);
  const previewEmpty = render(h(materialPreview.MaterialPreview, { kind: "foreshadow", fields: {}, showTitle: false }));
  assert.match(previewEmpty, /尚未填写资料/);

  // ---- 关系编辑器 ----
  const relationsHtml = render(h(relationsEditor.RelationsEditor, {
    relations: [{ targetId: "p2", relation: "师徒", note: "教过识字" }],
    characters: [
      { id: "p1", name: "陆知白" },
      { id: "p2", name: "沈青灯" },
    ],
    selfId: "p1",
    onChange: () => undefined,
  }));
  assert.match(relationsHtml, /人物关系/);
  assert.match(relationsHtml, /添加关系/);
  assert.match(relationsHtml, /关系类型：师徒 \/ 宿敌/);
  assert.match(relationsHtml, /教过识字/);
  const relationsEmpty = render(h(relationsEditor.RelationsEditor, {
    relations: [], characters: [{ id: "p1", name: "陆知白" }], selfId: "p1", title: null, onChange: () => undefined,
  }));
  assert.match(relationsEmpty, /还没有关系/);
  assert.doesNotMatch(relationsEmpty, /人物关系/, "title=null 时不渲染标题");

  // ---- 设定卡片编辑器：默认 Sheet 不参与 SSR（避免水合不一致） ----
  const editorBaseProps = {
    open: true, novelId: "n1", onClose: () => undefined, onSaved: () => undefined, onDeleted: () => undefined,
    chapters: [{ id: "c1", orderIndex: 0, title: "第一章 更漏" }],
  };
  assert.equal(renderInToast(h(characterEditor.CharacterEditor, { ...editorBaseProps, character: null, characters: [] })), "");
  assert.equal(renderInToast(h(worldEditor.WorldEditor, { ...editorBaseProps, setting: null, settings: [] })), "");
  assert.equal(renderInToast(h(locationEditor.LocationEditor, { ...editorBaseProps, place: null, places: [] })), "");
  assert.equal(renderInToast(h(foreshadowEditor.ForeshadowEditor, { ...editorBaseProps, foreshadow: null })), "");

  // ---- 档案编辑器：内联模式 SSR ----
  const sampleArchive = {
    id: "a1", novelId: "n1", chapterId: "c1", chapterTitle: "第一章 更漏", orderIndex: 1,
    chapterSummary: "陆知白在更漏亭值夜。",
    characterStates: [{ name: "陆知白", state: "坐在亭中", changes: "发现铜壶停摆" }],
    settingStates: [{ title: "更漏亭", state: "铜壶停摆" }],
    ledger: [{ name: "灯油", delta: "-1", balance: "6", note: "守夜" }],
    timeline: [{ storyTime: "入夜", event: "铜壶停摆" }],
    foreshadows: [{ title: "停摆的铜壶", status: "已埋设", note: "第三章回收" }],
    conflicts: [{ topic: "灯油余量", detail: "正文写余六盏，档案记七盏", status: "pending" }],
    status: "stale", sourceWordCount: 1200, generatedBy: "manual", model: "demo",
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
  };
  const archiveEditorEmpty = renderInToast(h(archiveEditor.ArchiveEditor, {
    open: true, novelId: "n1", archive: null, onClose: () => undefined, onSaved: () => undefined, inline: true,
  }));
  assert.match(archiveEditorEmpty, /手动编辑本章档案/);
  assert.match(archiveEditorEmpty, /没有可编辑的档案。/);

  const archiveEditorHtml = renderInToast(h(archiveEditor.ArchiveEditor, {
    open: true, novelId: "n1", archive: sampleArchive, onClose: () => undefined, onSaved: () => undefined, inline: true,
  }));
  assert.match(archiveEditorHtml, /本章档案（事实摘要）/);
  assert.match(archiveEditorHtml, /陆知白在更漏亭值夜。/);
  assert.match(archiveEditorHtml, /角色档案/);
  assert.match(archiveEditorHtml, /添加角色状态/);
  assert.match(archiveEditorHtml, /人物总账/);
  assert.match(archiveEditorHtml, /时间线/);
  assert.match(archiveEditorHtml, /伏笔状态/);
  assert.match(archiveEditorHtml, /待确认冲突/);
  assert.match(archiveEditorHtml, /保存档案/);
  const sheetArchiveEditor = renderInToast(h(archiveEditor.ArchiveEditor, {
    open: true, novelId: "n1", archive: sampleArchive, onClose: () => undefined, onSaved: () => undefined,
  }));
  assert.equal(sheetArchiveEditor, "", "Sheet 形态 SSR 不挂载");

  // ---- 档案详情：SSR 展示五块档案与冲突区 ----
  const detailHtml = renderInToast(h(archiveDetail.ArchiveDetail, {
    novelId: "n1", archive: sampleArchive, chapterNo: 1, onChanged: () => undefined,
  }));
  assert.match(detailHtml, /第 1 章 · 更漏/);
  assert.match(detailHtml, /1,200 正文/);
  assert.match(detailHtml, /手动维护/);
  assert.match(detailHtml, /你手动校订过这份档案/);
  assert.match(detailHtml, /档案可能已过期/);
  assert.match(detailHtml, /待确认冲突 1 项/);
  assert.match(detailHtml, /灯油余量/);
  assert.match(detailHtml, /本章档案/);
  assert.match(detailHtml, /陆知白在更漏亭值夜。/);
  assert.match(detailHtml, /角色档案/);
  assert.match(detailHtml, /陆知白/);
  assert.match(detailHtml, /发现铜壶停摆/);
  assert.match(detailHtml, /设定档案/);
  assert.match(detailHtml, /铜壶停摆/);
  assert.match(detailHtml, /人物总账/);
  assert.match(detailHtml, /灯油/);
  assert.match(detailHtml, /时间线/);
  assert.match(detailHtml, /入夜/);
  assert.match(detailHtml, /伏笔状态/);
  assert.match(detailHtml, /停摆的铜壶/);

  const freshArchive = { ...sampleArchive, status: "fresh", generatedBy: "ai", conflicts: [], foreshadows: [] };
  const freshHtml = renderInToast(h(archiveDetail.ArchiveDetail, {
    novelId: "n1", archive: freshArchive, onChanged: () => undefined,
  }));
  assert.match(freshHtml, /最新档案/);
  assert.match(freshHtml, /AI 提取/);
  assert.doesNotMatch(freshHtml, /你手动校订过这份档案/);
  assert.doesNotMatch(freshHtml, /档案可能已过期/);
  assert.doesNotMatch(freshHtml, /待确认冲突/);
  assert.doesNotMatch(freshHtml, /伏笔状态/);
}

// 重写完成后：27 文件不得再残留旧示例占位名
{
  const LEGACY = /潮信|周晚|陈伯|小满|顾衡/;
  for (const rel of TARGET_FILES) {
    assert.doesNotMatch(readText(rel), LEGACY, `${rel} 仍残留旧占位示例名`);
  }
}

console.log("[cr5b] ALL CONTRACTS PASSED (V1 utils/types/extract, V2 exports/SSR/boundaries)");
