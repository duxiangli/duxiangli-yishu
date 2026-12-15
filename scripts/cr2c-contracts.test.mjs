/**
 * 洁净室 Phase CR-2c 契约测试（test-first）：锁定 API 公共底座与系统 / 设置 / Provider / 备份 / 导入导出路由。
 *
 * C1 _lib/http 与 _lib/settings（以及 text/novels/providers/export/location-fields 公共工具）
 * C2 system 与 demo 路由
 * C3 providers/** 路由（CRUD / 掩码 / 端点保护 / 悬空引用清理 / 模型草稿）
 * C4 backup/export 与 backup/import 路由（头校验 / 预览 / 降级 / 指纹 / 工作区锁 / AI 活动流）
 * C5 import/txt、import/apply、export/[novelId] 路由（解析 / 原子导入 / 导出格式）
 *
 * 纯 node:assert + 隔离临时目录，零外网。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr2c-"));
const dbPath = path.join(dir, "yanfield.db");

process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_IN_DSH = "0";
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";
delete process.env.YANFIELD_SECRET_KEY;
delete process.env.YANFIELD_DATA_DIR;
delete process.env.DEEPSEEK_API_KEY;
delete process.env.YANFIELD_ACCESS_TOKEN;

/* ------------------------------ 打包 ------------------------------ */

const bundle = path.join(dir, "cr2c.mjs");
const entry = path.join(dir, "entry.ts");
const modules = [
  ["http", "src/yanfield/app/api/_lib/http.ts"],
  ["settingsLib", "src/yanfield/app/api/_lib/settings.ts"],
  ["exportLib", "src/yanfield/app/api/_lib/export.ts"],
  ["providersLib", "src/yanfield/app/api/_lib/providers.ts"],
  ["textLib", "src/yanfield/app/api/_lib/text.ts"],
  ["novelsLib", "src/yanfield/app/api/_lib/novels.ts"],
  ["locationFields", "src/yanfield/app/api/_lib/location-fields.ts"],
  ["openFolderLib", "src/yanfield/app/api/_lib/open-folder.ts"],
  ["providersRoute", "src/yanfield/app/api/providers/route.ts"],
  ["providerIdRoute", "src/yanfield/app/api/providers/[id]/route.ts"],
  ["providerBalanceRoute", "src/yanfield/app/api/providers/[id]/balance/route.ts"],
  ["providerTestRoute", "src/yanfield/app/api/providers/[id]/test/route.ts"],
  ["providerHarnessRoute", "src/yanfield/app/api/providers/harness/route.ts"],
  ["providerModelsRoute", "src/yanfield/app/api/providers/models/route.ts"],
  ["backupExportRoute", "src/yanfield/app/api/backup/export/route.ts"],
  ["backupImportRoute", "src/yanfield/app/api/backup/import/route.ts"],
  ["importApplyRoute", "src/yanfield/app/api/import/apply/route.ts"],
  ["importTxtRoute", "src/yanfield/app/api/import/txt/route.ts"],
  ["exportNovelRoute", "src/yanfield/app/api/export/[novelId]/route.ts"],
  ["settingsRoute", "src/yanfield/app/api/settings/route.ts"],
  ["systemRoute", "src/yanfield/app/api/system/route.ts"],
  ["demoRoute", "src/yanfield/app/api/demo/route.ts"],
  ["repo", "src/yanfield/lib/repo.ts"],
  ["db", "src/yanfield/lib/db/index.ts"],
  ["seed", "src/yanfield/lib/seed.ts"],
  ["backup", "src/yanfield/lib/db/backup.ts"],
  ["backupFile", "src/yanfield/lib/db/backup-file.ts"],
  ["auth", "src/yanfield/lib/server/auth.ts"],
  ["mutationLock", "src/yanfield/lib/workspace/mutation-lock.ts"],
  ["sse", "src/yanfield/app/api/ai/sse.ts"],
];
fs.writeFileSync(
  entry,
  modules.map(([name, rel]) => `export * as ${name} from ${JSON.stringify(abs(rel))};`).join("\n"),
  "utf8",
);

await esbuild.build({
  entryPoints: [entry],
  outfile: bundle,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite"],
  alias: {
    "@": abs("src/yanfield"),
    "next/server": abs("src/shims/next-server.ts"),
  },
  // 与 scripts/build-standalone.mjs 一致：`@/package.json` 指向仓库根版本。
  plugins: [{
    name: "root-package-json",
    setup(build) {
      build.onResolve({ filter: /^@\/package\.json$/ }, () => ({ path: abs("package.json") }));
    },
  }],
  // 与 standalone 打包一致：部分 CJS 依赖（sanitize-html / turndown）内部走动态 require。
  banner: { js: "import { createRequire as __yfCreateRequire } from \"node:module\"; const require = __yfCreateRequire(import.meta.url);" },
  logLevel: "silent",
});

const mod = await import(pathToFileURL(bundle).href);
const {
  http, settingsLib, exportLib, providersLib, textLib, novelsLib, locationFields, openFolderLib,
  providersRoute, providerIdRoute, providerBalanceRoute, providerTestRoute, providerHarnessRoute, providerModelsRoute,
  backupExportRoute, backupImportRoute, importApplyRoute, importTxtRoute, exportNovelRoute,
  settingsRoute, systemRoute, demoRoute,
  repo, db, seed, backup, backupFile, auth, mutationLock, sse,
} = mod;

/* ------------------------------ 工具 ------------------------------ */

const routeCtx = (params = {}) => ({ params: Promise.resolve(params) });
const jsonRequest = (url, method, body, headers = {}) =>
  new Request(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const jsonBody = async (response) => {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};
function expectApiError(fn, status, pattern) {
  assert.throws(
    fn,
    (error) => {
      assert.equal(error?.status, status, `status 应为 ${status}，实际 ${error?.status}: ${error?.message}`);
      if (pattern) assert.match(String(error?.message), pattern);
      return true;
    },
  );
}
const cloneValue = (value) => JSON.parse(JSON.stringify(value));
const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");

let createdProviderIds = [];
const rememberProvider = (id) => {
  createdProviderIds.push(id);
  return id;
};

try {
  await seed.ensureReady();

  /* ================================================================
   * C1 _lib/http 与 _lib/settings（及公共工具）
   * ============================================================== */
  {
    // ---- readBody / readOptionalBody ----
    assert.deepEqual(await http.readBody(jsonRequest("http://yanfield.local/api/x", "POST", { a: 1 })), { a: 1 });
    await assert.rejects(() => http.readBody(new Request("http://yanfield.local/api/x", { method: "POST" })), (error) =>
      error?.status === 400 && /请求体不能为空/.test(error.message),
    );
    await assert.rejects(() => http.readBody(jsonRequest("http://yanfield.local/api/x", "POST", [1])), (error) =>
      error?.status === 400 && /请求体不能为空/.test(error.message),
    );
    assert.deepEqual(await http.readOptionalBody(new Request("http://yanfield.local/api/x", { method: "POST" })), {});
    assert.deepEqual(
      await http.readOptionalBody(new Request("http://yanfield.local/api/x", { method: "POST", body: "null" })),
      {},
    );
    assert.deepEqual(
      await http.readOptionalBody(new Request("http://yanfield.local/api/x", { method: "POST", body: "{\"x\":2}" })),
      { x: 2 },
    );
    await assert.rejects(
      () => http.readOptionalBody(new Request("http://yanfield.local/api/x", { method: "POST", body: "[1]" })),
      (error) => error?.status === 400 && /请求体必须是 JSON 对象/.test(error.message),
    );
    await assert.rejects(
      () => http.readOptionalBody(new Request("http://yanfield.local/api/x", { method: "POST", body: "{oops" })),
      (error) => error?.status === 400 && /请求体不是合法 JSON/.test(error.message),
    );

    // ---- optionalSyncId ----
    assert.equal(http.optionalSyncId({}), undefined);
    assert.equal(http.optionalSyncId({ id: "abc_DEF-09" }), "abc_DEF-09");
    assert.equal(http.optionalSyncId({ id: "x".repeat(64) }), "x".repeat(64));
    assert.equal(http.optionalSyncId({ id: "x".repeat(65) }), null);
    assert.equal(http.optionalSyncId({ id: "bad id" }), null);
    assert.equal(http.optionalSyncId({ id: 123 }), null);
    assert.equal(http.optionalSyncId({ id: "" }), null);

    // ---- isObject ----
    assert.equal(http.isObject({}), true);
    assert.equal(http.isObject([]), false);
    assert.equal(http.isObject(null), false);
    assert.equal(http.isObject("x"), false);

    // ---- pickFields：8 种类型 ----
    const spec = {
      s: "str",
      n: "num",
      b: "bool",
      "str|null": "str|null",
      "num|null": "num|null",
      sa: "str[]",
      o: "obj",
      j: "json",
    };
    const source = { s: "x", n: "42.5", b: "true", "str|null": null, "num|null": "3.5", sa: ["a", "b"], o: { k: 1 }, j: { deep: [1, 2] }, extra: "ignored" };
    const picked = http.pickFields(source, spec);
    assert.deepEqual(picked, {
      s: "x",
      n: 42.5,
      b: true,
      "str|null": null,
      "num|null": 3.5,
      sa: ["a", "b"],
      o: { k: 1 },
      j: { deep: [1, 2] },
    });
    assert.equal("extra" in picked, false, "未列入白名单的字段不得被拾取");
    assert.deepEqual(
      http.pickFields({ b: 1, "str|null": "ok", "num|null": null, n: 7, s: "y" }, {
        b: "bool", "str|null": "str|null", "num|null": "num|null", n: "num", s: "str", missing: "str",
      }),
      { b: true, "str|null": "ok", "num|null": null, n: 7, s: "y" },
    );
    assert.equal(http.pickFields({ b: "0" }, { b: "bool" }).b, false);
    assert.equal(http.pickFields({ b: "false" }, { b: "bool" }).b, false);
    assert.equal(http.pickFields({ b: 0 }, { b: "bool" }).b, false);

    const badCases = [
      [{ s: 1 }, { s: "str" }, /字段 s 必须是字符串/],
      [{ n: "abc" }, { n: "num" }, /字段 n 必须是数字/],
      [{ b: "maybe" }, { b: "bool" }, /字段 b 必须是布尔值/],
      [{ sa: ["a", 1] }, { sa: "str[]" }, /字段 sa 必须是字符串数组/],
      [{ sa: "a" }, { sa: "str[]" }, /字段 sa 必须是字符串数组/],
      [{ o: [] }, { o: "obj" }, /字段 o 必须是对象/],
      [{ "str|null": 1 }, { "str|null": "str|null" }, /字段 str\|null 必须是字符串/],
      [{ "num|null": "x" }, { "num|null": "num|null" }, /字段 num\|null 必须是数字/],
    ];
    for (const [body, fieldSpec, pattern] of badCases) {
      expectApiError(() => http.pickFields(body, fieldSpec), 400, pattern);
    }
    expectApiError(() => http.pickFields({ j: 1n }, { j: "json" }), 400, /字段 j 必须是可序列化的 JSON 值/);
    assert.deepEqual(http.pickFields({ j: "123" }, { j: "json" }), { j: "123" }, "json 类型不强行改变值");

    // ---- requireString / optionalString / pickEnum / requireArray ----
    assert.equal(http.requireString({ name: "  hello  " }, "name", "名称"), "hello");
    expectApiError(() => http.requireString({}, "name", "名称"), 400, /名称不能为空/);
    expectApiError(() => http.requireString({ name: "   " }, "name", "名称"), 400, /名称不能为空/);
    expectApiError(() => http.requireString({ name: 1 }, "name", "名称"), 400, /名称不能为空/);
    assert.equal(http.optionalString({}, "x"), undefined);
    assert.equal(http.optionalString({ x: " keep " }, "x"), " keep ");
    expectApiError(() => http.optionalString({ x: 1 }, "x"), 400, /字段 x 必须是字符串/);
    assert.equal(http.pickEnum({}, "mode", ["a", "b"]), undefined);
    assert.equal(http.pickEnum({ mode: "b" }, "mode", ["a", "b"], "模式"), "b");
    expectApiError(() => http.pickEnum({ mode: "c" }, "mode", ["a", "b"], "模式"), 400, /模式取值不合法/);
    expectApiError(() => http.pickEnum({ mode: 1 }, "mode", ["a", "b"], "模式"), 400, /模式取值不合法/);
    const list = ["x"];
    assert.equal(http.requireArray({ items: list }, "items", "列表"), list);
    expectApiError(() => http.requireArray({ items: [] }, "items", "列表"), 400, /列表不能为空/);
    expectApiError(() => http.requireArray({ items: "x" }, "items", "列表"), 400, /列表不能为空/);

    // ---- queryParam / requireQueryParam ----
    const qUrl = "http://yanfield.local/api/x?a=%20hi%20&empty=%20&blank=";
    assert.equal(http.queryParam(new Request(qUrl), "a"), "hi");
    assert.equal(http.queryParam(new Request(qUrl), "empty"), undefined);
    assert.equal(http.queryParam(new Request(qUrl), "blank"), undefined);
    assert.equal(http.queryParam(new Request(qUrl), "missing"), undefined);
    assert.equal(http.requireQueryParam(new Request(qUrl), "a", "参数A"), "hi");
    expectApiError(() => http.requireQueryParam(new Request(qUrl), "empty", "参数A"), 400, /缺少查询参数 参数A/);

    // ---- 枚举导出 ----
    for (const key of [
      "NOVEL_STATUSES", "CHAPTER_STATUSES", "CHARACTER_ROLES", "WORLD_CATEGORIES",
      "WORLD_IMPORTANCES", "FORESHADOW_STATUSES", "ARCHIVE_STATUSES", "AI_FEATURES", "AGENT_IDS",
    ]) {
      assert.ok(Array.isArray(http[key]) && http[key].length > 0, `${key} 必须保持非空数组导出`);
    }
    assert.ok(http.AGENT_IDS.includes("custom"));

    // ---- location-fields ----
    assert.deepEqual(locationFields.LOCATION_FIELDS, {
      name: "str",
      aliases: "str[]",
      kind: "str",
      importance: "str",
      parentId: "str|null",
      summary: "str",
      sensory: "str",
      layout: "str",
      occupants: "str",
      rules: "str",
      storyRole: "str",
      currentState: "str",
      tags: "str[]",
      aiVisible: "bool",
      revealAtChapter: "num|null",
      pinned: "bool",
    });
    assert.equal(typeof openFolderLib.openFolder, "function");

    // ---- text 包装 ----
    assert.equal(textLib.countWords("<p>你好 world 123</p>"), 4);
    assert.equal(textLib.stripHtml("<p>你好<br />世界</p>"), "你好\n世界");
    assert.equal(textLib.looksLikeHtml("<p>a</p>"), true);
    assert.equal(textLib.looksLikeHtml("纯文本"), false);
    assert.equal(textLib.textToHtml("第一段\n\n第二段"), "<p>第一段</p><p>第二段</p>");
    assert.equal(textLib.toContentHtml("纯文本\n换行"), "<p>纯文本<br />换行</p>");
    assert.equal(
      textLib.toContentHtml('<p onclick="x()">安全<script>alert(1)</script><iframe src="x"></iframe>正文</p>'),
      "<p>安全正文</p>",
    );
    assert.ok(textLib.DEFAULT_SPLIT_REGEX.length > 0);
    assert.equal(textLib.MAX_IMPORT_CHAPTERS, 2000);
    const splitDrafts = textLib.splitChapters("第一章 起风\n正文甲\n第二章 落雨\n正文乙", undefined, "正文");
    assert.deepEqual(splitDrafts.map((item) => item.title), ["第一章 起风", "第二章 落雨"]);
    assert.deepEqual(splitDrafts.map((item) => item.content), ["正文甲", "正文乙"]);
    assert.deepEqual(
      textLib.splitChapters("只有一段正文", undefined, "正文"),
      [{ title: "正文", content: "只有一段正文" }],
    );
    expectApiError(() => textLib.splitChapters("甲", "(", "正文"), 400, /章节分割正则无效/);

    // ---- providers 公共工具 ----
    assert.deepEqual([...providersLib.PROVIDER_KINDS], ["deepseek", "demo", "harness"]);
    assert.equal(providersLib.normalizeBaseUrl("  https://api.deepseek.com///  "), "https://api.deepseek.com");
    assert.equal(providersLib.providerBaseUrlError("anything", "demo"), null);
    assert.equal(providersLib.providerBaseUrlError("harness:deepseek-account", "harness"), null);
    assert.equal(providersLib.providerBaseUrlError("harness:bad route", "harness"), "Harness 路由格式无效");
    assert.equal(providersLib.providerBaseUrlError("https://api.deepseek.com/v1", "deepseek"), null);
    assert.equal(providersLib.providerBaseUrlError("http://127.0.0.1:11434/v1", "deepseek"), null);
    assert.equal(providersLib.providerBaseUrlError("ftp://example.com", "deepseek"), "接口地址必须是 HTTP(S) 地址");
    assert.equal(providersLib.providerBaseUrlError("https://user:pass@example.com", "deepseek"), "接口地址不能包含用户名或密码");
    assert.equal(
      providersLib.providerBaseUrlError("https://example.com/v1?api_key=secret", "deepseek"),
      "接口地址不能包含密钥参数",
    );
    assert.equal(
      providersLib.providerBaseUrlError("https://example.com/v1?token=secret", "deepseek"),
      "接口地址不能包含密钥参数",
    );
    assert.equal(providersLib.providerBaseUrlError("not a url", "deepseek"), "接口地址必须是有效的 HTTP(S) 地址");
    assert.equal(providersLib.maskApiKey(""), "");
    assert.equal(providersLib.maskApiKey("123456789012"), "****");
    assert.equal(providersLib.maskApiKey("sk-1234567890abcd"), "sk-****abcd");
    assert.equal(providersLib.isMaskedApiKey("sk-****abcd"), true);
    assert.equal(providersLib.isMaskedApiKey("sk-real-key"), false);
    const masked = providersLib.maskProvider({
      id: "prov_x", name: "x", kind: "deepseek", baseUrl: "https://api.deepseek.com", apiKey: "sk-1234567890abcd",
      models: [], enabled: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    });
    assert.equal(masked.apiKey, "");
    assert.equal(masked.apiKeyMasked, "sk-****abcd");
    assert.equal(masked.hasKey, true);
    const emptyMasked = providersLib.maskProvider({
      id: "prov_y", name: "y", kind: "demo", baseUrl: "", apiKey: "",
      models: [], enabled: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    });
    assert.equal(emptyMasked.apiKeyMasked, "");
    assert.equal(emptyMasked.hasKey, false);

    // ---- export 公共工具 ----
    assert.equal(exportLib.asExportFormat(undefined), "md");
    assert.equal(exportLib.asExportFormat("txt"), "txt");
    assert.equal(exportLib.asExportFormat("pdf"), "md");
    assert.equal(exportLib.asExportScope(undefined), "book");
    assert.equal(exportLib.asExportScope("volume"), "volume");
    assert.equal(exportLib.asExportScope("chapter"), "chapter");
    assert.equal(exportLib.asExportScope("other"), "book");
    assert.equal(exportLib.dateStamp(new Date(2026, 0, 5)), "20260105");
    assert.equal(exportLib.safeFileName('  a/b:c*d?e"f<g>h|i  '), "a b c d e f g h i");
    assert.equal(exportLib.safeFileName("   "), "yanfield");
    assert.equal(Array.from(exportLib.safeFileName("字".repeat(100))).length, 80);
    const directExport = exportLib.buildExport({
      novel: { title: "直接导出", author: "甲", genre: "悬疑", tags: ["一"], synopsis: "简介", id: "n1" },
      format: "md",
      scope: "chapter",
      volumes: [],
      looseChapters: [{ id: "c1", title: "单章", content: "<p>正文</p>" }],
    });
    assert.ok(directExport.body.startsWith("# 直接导出"));
    assert.ok(directExport.body.includes("> 简介"));
    assert.ok(directExport.body.includes("## 单章"));
    assert.ok(directExport.body.includes("正文"));
    assert.match(directExport.fileName, /^直接导出-单章-\d{8}\.md$/);
    assert.equal(directExport.contentType, "text/markdown; charset=utf-8");
    const directResponse = exportLib.buildExportResponse(directExport);
    assert.equal(directResponse.status, 200);
    assert.match(directResponse.headers.get("content-disposition"), /filename="yanfield-\d{8}\.md"; filename\*=UTF-8''/);
    assert.equal(directResponse.headers.get("cache-control"), "no-store");

    // ---- settings 深度合并与校验 ----
    const base = repo.getSettings();
    const patch = settingsLib.buildSettingsPatch(base, {
      editorFontSize: 99,
      editorLineHeight: 5,
      editorFontWeight: 333,
      editorLetterSpacing: 0.5,
      paragraphSpacing: -5,
      pagePaddingX: 5,
      pagePaddingY: 999,
      maxContentWidth: 500,
      autoSaveDelayMs: 50,
      dailyWordGoal: -10,
      memoryAutoExtractMinCharDelta: 9999,
      autoSave: "true",
      theme: "dark",
      proseFont: "sans",
      uiFont: "large",
    });
    assert.equal(patch.editorFontSize, 36);
    assert.equal(patch.editorLineHeight, 3);
    assert.equal(patch.editorFontWeight, 300);
    assert.equal(patch.editorLetterSpacing, 0.1);
    assert.equal(patch.paragraphSpacing, 0);
    assert.equal(patch.pagePaddingX, 16);
    assert.equal(patch.pagePaddingY, 160);
    assert.equal(patch.maxContentWidth, 620);
    assert.equal(patch.autoSaveDelayMs, 200);
    assert.equal(patch.dailyWordGoal, 0);
    assert.equal(patch.memoryAutoExtractMinCharDelta, 2000);
    assert.equal(patch.autoSave, true);
    assert.equal(patch.theme, "dark");
    assert.equal(patch.proseFont, "sans");
    assert.equal(patch.uiFont, "large");
    assert.equal(settingsLib.buildSettingsPatch(base, { editorFontSize: 1, maxContentWidth: 0 }).editorFontSize, 12);
    assert.equal(settingsLib.buildSettingsPatch(base, { maxContentWidth: 0 }).maxContentWidth, 0);
    assert.equal(settingsLib.buildSettingsPatch(base, { editorFontWeight: 450 }).editorFontWeight, 400);
    assert.equal(settingsLib.buildSettingsPatch(base, { editorFontWeight: 460 }).editorFontWeight, 500);
    assert.equal(settingsLib.buildSettingsPatch(base, { editorLetterSpacing: -1 }).editorLetterSpacing, 0);
    assert.equal(settingsLib.buildSettingsPatch(base, { editorLineHeight: 0.5 }).editorLineHeight, 1.2);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { theme: "neon" }), 400, /主题取值不合法/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { proseFont: "mono" }), 400, /正文字体取值不合法/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { uiFont: "huge" }), 400, /界面字号取值不合法/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { editorFontSize: "big" }), 400, /字段 editorFontSize 必须是数字/);
    assert.deepEqual(settingsLib.buildSettingsPatch(base, { unknownField: 123 }), {}, "未知字段必须被忽略");

    // defaultContext 深合并
    const contextPatch = settingsLib.buildSettingsPatch(base, {
      defaultContext: {
        includeCharacters: !base.defaultContext.includeCharacters,
        archiveDepth: 3.8,
        contextBudget: 4321.9,
        maxTokens: 2048,
        customInstruction: "  保持  ",
        chapterSummaryMode: "tail",
        characterDetail: "full",
        ignoredNested: true,
      },
    });
    assert.equal(contextPatch.defaultContext.includeCharacters, !base.defaultContext.includeCharacters);
    assert.equal(contextPatch.defaultContext.archiveDepth, 3);
    assert.equal(contextPatch.defaultContext.contextBudget, 4321);
    assert.equal(contextPatch.defaultContext.maxTokens, 2048);
    assert.equal(contextPatch.defaultContext.customInstruction, "  保持  ");
    assert.equal(contextPatch.defaultContext.chapterSummaryMode, "tail");
    assert.equal(contextPatch.defaultContext.characterDetail, "full");
    assert.equal("ignoredNested" in contextPatch.defaultContext, false);
    assert.equal(contextPatch.defaultContext.includeNovelOutline, base.defaultContext.includeNovelOutline, "未提及字段保留原值");
    expectApiError(() => settingsLib.buildSettingsPatch(base, { defaultContext: null }), 400, /defaultContext 必须是对象/);
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { defaultContext: { includeCharacters: "yes" } }),
      400,
      /defaultContext\.includeCharacters 必须是布尔值/,
    );
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { defaultContext: { contextBudget: -1 } }),
      400,
      /defaultContext\.contextBudget 必须是非负数字/,
    );
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { defaultContext: { contextBudget: 2_000_001 } }),
      400,
      /上下文预算最多 2000000 tokens/,
    );
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { defaultContext: { maxTokens: 64_001 } }),
      400,
      /单次输出上限最多 64000 tokens/,
    );
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { defaultContext: { customInstruction: 1 } }),
      400,
      /defaultContext\.customInstruction 必须是字符串/,
    );
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { defaultContext: { chapterSummaryMode: "weird" } }),
      400,
      /defaultContext\.chapterSummaryMode取值不合法/,
    );

    // models 深合并与 chat/prose 归一
    const chatOnly = settingsLib.buildSettingsPatch(base, {
      models: { chat: { providerId: "prov_chat", model: "  m-1  " } },
    });
    assert.deepEqual(chatOnly.models.chat, { providerId: "prov_chat", model: "m-1" });
    assert.deepEqual(chatOnly.models.prose, { providerId: "prov_chat", model: "m-1" });
    assert.notEqual(chatOnly.models.chat, chatOnly.models.prose, "两个槽位必须是独立对象");
    const proseOnly = settingsLib.buildSettingsPatch(base, {
      models: { prose: { providerId: null, model: "m-2" } },
    });
    assert.deepEqual(proseOnly.models.chat, { providerId: null, model: "m-2" });
    assert.deepEqual(proseOnly.models.prose, { providerId: null, model: "m-2" });
    assert.deepEqual(
      settingsLib.buildSettingsPatch(base, { models: { chat: { providerId: null, model: "" }, prose: { providerId: null, model: "" } } }).models,
      { chat: { providerId: null, model: "" }, prose: { providerId: null, model: "" } },
    );
    expectApiError(() => settingsLib.buildSettingsPatch(base, { models: null }), 400, /models 必须是对象/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { models: { chat: "x" } }), 400, /models\.chat 必须是对象/);
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { models: { chat: { providerId: 3 } } }),
      400,
      /models\.chat\.providerId 必须是字符串或 null/,
    );
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { models: { prose: { model: 3 } } }),
      400,
      /models\.prose\.model 必须是字符串/,
    );

    // customAgent
    const customPatch = settingsLib.buildSettingsPatch(base, { customAgent: { name: "  新名字 ", role: " 角色 " } });
    assert.equal(customPatch.customAgent.name, "  新名字 ", "customAgent 保持原样（不 trim）");
    assert.equal(customPatch.customAgent.role, " 角色 ");
    assert.equal(customPatch.customAgent.persona, base.customAgent.persona);
    assert.equal(customPatch.customAgent.greeting, base.customAgent.greeting);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { customAgent: [] }), 400, /customAgent 必须是对象/);
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { customAgent: { name: 1 } }),
      400,
      /customAgent\.name 必须是字符串/,
    );

    // agentOverrides
    const agentId = http.AGENT_IDS[0];
    const longName = `  ${"a".repeat(600)}`;
    const overridden = settingsLib.buildSettingsPatch(base, {
      agentOverrides: { [agentId]: { name: longName, instructions: "  do  ", greeting: "hi" } },
    });
    assert.deepEqual(overridden.agentOverrides[agentId], {
      name: "a".repeat(500),
      instructions: "do",
      greeting: "hi",
    });
    const partialOverride = settingsLib.buildSettingsPatch(
      { ...base, agentOverrides: overridden.agentOverrides },
      { agentOverrides: { [agentId]: { instructions: "   " } } },
    );
    assert.equal(partialOverride.agentOverrides[agentId].instructions, undefined, "空串必须删除该字段");
    assert.equal(partialOverride.agentOverrides[agentId].name, "a".repeat(500), "同对象其他字段保留");
    const clearedOverride = settingsLib.buildSettingsPatch(
      { ...base, agentOverrides: { [agentId]: { name: "solo" } } },
      { agentOverrides: { [agentId]: { name: "" } } },
    );
    assert.equal(clearedOverride.agentOverrides[agentId], undefined, "字段清空后整个覆盖项移除");
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { agentOverrides: { not_an_agent: {} } }),
      400,
      /agentOverrides\.not_an_agent 不是有效的智能体 id/,
    );
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { agentOverrides: { [agentId]: null } }),
      400,
      new RegExp(`agentOverrides\\.${agentId} 必须是对象`),
    );
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { agentOverrides: { [agentId]: { name: 1 } } }),
      400,
      new RegExp(`agentOverrides\\.${agentId}\\.name 必须是字符串`),
    );

    // aiPricing
    const pricing = settingsLib.buildSettingsPatch(base, {
      aiPricing: { inputPerMillion: 1.23456, outputPerMillion: "2.5", cachedInputPerMillion: null },
    });
    assert.equal(pricing.aiPricing.inputPerMillion, 1.2346);
    assert.equal(pricing.aiPricing.outputPerMillion, 2.5);
    assert.equal("cachedInputPerMillion" in pricing.aiPricing, false);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { aiPricing: null }), 400, /aiPricing 必须是对象/);
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { aiPricing: { inputPerMillion: -1 } }),
      400,
      /aiPricing\.inputPerMillion 必须是 0 到 100000 之间的数字/,
    );
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { aiPricing: { outputPerMillion: 100001 } }),
      400,
      /aiPricing\.outputPerMillion 必须是 0 到 100000 之间的数字/,
    );

    // rag
    const rag = settingsLib.buildSettingsPatch(base, {
      rag: { enabled: true, providerId: null, model: `  ${"m".repeat(220)}  `, topK: 5 },
    });
    assert.equal(rag.rag.enabled, true);
    assert.equal(rag.rag.providerId, null);
    assert.equal(rag.rag.model.length, 200);
    assert.equal(rag.rag.topK, 5);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { rag: null }), 400, /rag 必须是对象/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { rag: { enabled: "yes" } }), 400, /rag\.enabled 必须是布尔值/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { rag: { providerId: 1 } }), 400, /rag\.providerId 必须是字符串或 null/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { rag: { model: 1 } }), 400, /rag\.model 必须是字符串/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { rag: { topK: 0 } }), 400, /rag\.topK 必须是 1 至 20/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { rag: { topK: 1.5 } }), 400, /rag\.topK 必须是 1 至 20/);

    // styleDna
    const styleDna = settingsLib.buildSettingsPatch(base, {
      styleDna: { summary: "  文风  ", forbiddenWords: [" a ", "a", "", ` ${"b".repeat(120)}`] },
    });
    assert.equal(styleDna.styleDna.summary, "文风");
    assert.deepEqual(styleDna.styleDna.forbiddenWords, ["a", "b".repeat(100)]);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { styleDna: null }), 400, /styleDna 必须是对象/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { styleDna: { summary: 1 } }), 400, /styleDna\.summary 必须是字符串/);
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { styleDna: { forbiddenWords: "x" } }),
      400,
      /styleDna\.forbiddenWords 格式不正确/,
    );
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { styleDna: { forbiddenWords: Array.from({ length: 201 }, () => "w") } }),
      400,
      /styleDna\.forbiddenWords 格式不正确/,
    );

    // memes
    const memes = settingsLib.buildSettingsPatch(base, {
      memes: { enabled: true, defaultIntensity: "heavy", defaultAdaptation: "adapted", autoSelect: true, cooldownDays: 365, promptBudget: 8000 },
    });
    assert.deepEqual(memes.memes, {
      enabled: true,
      defaultIntensity: "heavy",
      defaultAdaptation: "adapted",
      autoSelect: true,
      cooldownDays: 365,
      promptBudget: 8000,
    });
    expectApiError(() => settingsLib.buildSettingsPatch(base, { memes: null }), 400, /memes 必须是对象/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { memes: { enabled: "yes" } }), 400, /memes\.enabled 必须是布尔值/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { memes: { defaultIntensity: "max" } }), 400, /memes\.defaultIntensity 无效/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { memes: { defaultAdaptation: "x" } }), 400, /memes\.defaultAdaptation 无效/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { memes: { autoSelect: 1 } }), 400, /memes\.autoSelect 必须是布尔值/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { memes: { cooldownDays: 366 } }), 400, /memes\.cooldownDays 必须是 0–365 的整数/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { memes: { promptBudget: 399 } }), 400, /memes\.promptBudget 必须是 400–8000 的整数/);

    // goldenSnippets
    const snippets = settingsLib.buildSettingsPatch(base, {
      goldenSnippets: [
        { id: "s1", tag: " 标签 ", text: " 内容 ", createdAt: "2026-01-01T00:00:00.000Z" },
        { id: "", tag: "x", text: "y" },
        { id: "s2", tag: "t", text: "   " },
      ],
    });
    assert.deepEqual(snippets.goldenSnippets, [
      { id: "s1", tag: "标签", text: "内容", createdAt: "2026-01-01T00:00:00.000Z" },
    ]);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { goldenSnippets: "x" }), 400, /goldenSnippets 格式不正确/);
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { goldenSnippets: [{ id: 1, tag: "t", text: "x" }] }),
      400,
      /goldenSnippets 格式不正确/,
    );

    // modelThinking
    const thinking = settingsLib.buildSettingsPatch(base, { modelThinking: { "provider/model": "high" } });
    assert.equal(thinking.modelThinking["provider/model"], "high");
    expectApiError(() => settingsLib.buildSettingsPatch(base, { modelThinking: [] }), 400, /modelThinking 必须是模型档位映射/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { modelThinking: { "": "high" } }), 400, /思考档位无效/);
    expectApiError(() => settingsLib.buildSettingsPatch(base, { modelThinking: { m: "extreme" } }), 400, /思考档位无效/);
    expectApiError(
      () => settingsLib.buildSettingsPatch(base, { modelThinking: { [ "k".repeat(513) ]: "high" } }),
      400,
      /思考档位无效/,
    );
    const manyThinking = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`k${i}`, "low"]));
    expectApiError(() => settingsLib.buildSettingsPatch(base, { modelThinking: manyThinking }), 400, /modelThinking 必须是模型档位映射/);

    // ---- settings 路由 ----
    const settingsGet = await settingsRoute.GET(new Request("http://yanfield.local/api/settings"), routeCtx());
    assert.equal(settingsGet.status, 200);
    assert.deepEqual(await settingsGet.json(), { ...repo.getSettings(), aiPricing: repo.getEffectiveAiPricing() });
    const settingsNoPatch = await settingsRoute.PATCH(
      jsonRequest("http://yanfield.local/api/settings", "PATCH", { notARealField: 1 }),
      routeCtx(),
    );
    assert.equal(settingsNoPatch.status, 400);
    assert.match((await settingsNoPatch.json()).error, /没有可更新的设置字段/);
    const settingsPatched = await settingsRoute.PATCH(
      jsonRequest("http://yanfield.local/api/settings", "PATCH", { dailyWordGoal: 1234 }),
      routeCtx(),
    );
    assert.equal(settingsPatched.status, 200);
    const patchedBody = await settingsPatched.json();
    assert.equal(patchedBody.dailyWordGoal, 1234);
    assert.equal(patchedBody.aiPricing.inputPerMillion >= 0, true);
    await settingsRoute.PATCH(jsonRequest("http://yanfield.local/api/settings", "PATCH", { dailyWordGoal: 0 }), routeCtx());

    console.log("[cr2c] C1 passed (http, settings, text, providers/export/novels tools, location-fields)");
  }

  /* ================================================================
   * C2 system 与 demo 路由
   * ============================================================== */
  {
    auth.resetAuthGuard();
    const infoRes = await systemRoute.GET(new Request("http://yanfield.local/api/system"), routeCtx());
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.equal(info.version, JSON.parse(fs.readFileSync(abs("package.json"), "utf8")).version);
    assert.equal(info.schemaVersion, db.SCHEMA_VERSION);
    assert.equal(info.workspaceRevision, db.getWorkspaceRevision());
    assert.equal(info.dbPath, db.getDbPath());
    assert.equal(info.dataDir, path.dirname(db.getDbPath()));
    assert.equal(info.customDbPath, db.hasCustomDbPath());
    assert.equal(typeof info.secretStorageMode, "string");
    assert.equal(typeof info.unrecoverableLegacyCredentials, "number");
    for (const key of ["version", "schemaVersion", "workspaceRevision", "secretStorageMode", "dbPath", "dataDir", "customDbPath", "unrecoverableLegacyCredentials"]) {
      assert.ok(key in info, `SystemInfo 缺少字段 ${key}`);
    }

    const wrongTypeRes = await systemRoute.POST(
      new Request("http://yanfield.local/api/system", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({ action: "open-data-dir" }),
      }),
      routeCtx(),
    );
    assert.equal(wrongTypeRes.status, 415);
    assert.match((await wrongTypeRes.json()).error, /需要 JSON 请求/);

    const noTypeRes = await systemRoute.POST(
      new Request("http://yanfield.local/api/system", { method: "POST", body: "{}" }),
      routeCtx(),
    );
    assert.equal(noTypeRes.status, 415);

    const unsupported = await systemRoute.POST(
      jsonRequest("http://yanfield.local/api/system", "POST", { action: "delete-everything" }),
      routeCtx(),
    );
    assert.equal(unsupported.status, 400);
    assert.match((await unsupported.json()).error, /不支持的操作/);

    // 远程模式：GET 放行，POST 403
    auth.initAuthGuard({
      host: "0.0.0.0",
      port: 4780,
      accessToken: "cr2c-token-0123456789abcdef",
      corsOrigins: [],
      trustProxy: false,
    });
    try {
      assert.equal(auth.getAuthGuard()?.authRequired, true);
      const remoteGet = await systemRoute.GET(new Request("http://yanfield.local/api/system"), routeCtx());
      assert.equal(remoteGet.status, 200, "远程模式 GET /api/system 必须仍可读");
      const remotePost = await systemRoute.POST(
        jsonRequest("http://yanfield.local/api/system", "POST", { action: "open-data-dir" }),
        routeCtx(),
      );
      assert.equal(remotePost.status, 403, "远程模式 POST /api/system 必须 403");
      assert.match((await remotePost.json()).error, /远程模式下不允许打开宿主机目录/);
    } finally {
      auth.resetAuthGuard();
    }

    // demo 路由：重置产出《更漏亭》
    const resetRes = await demoRoute.POST(jsonRequest("http://yanfield.local/api/demo", "POST", { reset: true }), routeCtx());
    assert.equal(resetRes.status, 201);
    const resetNovel = await resetRes.json();
    assert.equal(resetNovel.title, "更漏亭");
    assert.ok(resetNovel.id);
    assert.equal(repo.getNovel(resetNovel.id)?.title, "更漏亭");
    const resetByString = await demoRoute.POST(jsonRequest("http://yanfield.local/api/demo", "POST", { reset: "true" }), routeCtx());
    assert.equal(resetByString.status, 201);
    assert.equal((await resetByString.json()).title, "更漏亭");
    console.log("[cr2c] C2 passed (system GET/POST security, demo reset 《更漏亭》)");
  }

  /* ================================================================
   * C3 providers/** 路由
   * ============================================================== */
  {
    // GET 列表：已种子化的 demo provider 必须脱敏
    const listRes = await providersRoute.GET(new Request("http://yanfield.local/api/providers"), routeCtx());
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.ok(Array.isArray(listBody.items) && listBody.items.length >= 1);
    for (const item of listBody.items) {
      assert.equal(item.apiKey, "");
      assert.equal(typeof item.apiKeyMasked, "string");
      assert.equal(typeof item.hasKey, "boolean");
    }
    const demoProvider = listBody.items.find((item) => item.kind === "demo");
    assert.ok(demoProvider, "首次引导必须存在离线演示 provider");

    // POST 创建 + 掩码
    const createRes = await providersRoute.POST(
      jsonRequest("http://yanfield.local/api/providers", "POST", {
        name: " 测试服务 ",
        kind: "deepseek",
        baseUrl: "https://api.deepseek.com",
        apiKey: "sk-test-1234567890abcd",
        models: [{ id: "deepseek-chat", label: "Chat" }],
        enabled: false,
      }),
      routeCtx(),
    );
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    rememberProvider(created.id);
    assert.equal(created.name, "测试服务");
    assert.equal(created.apiKey, "");
    assert.equal(created.apiKeyMasked, "sk-****abcd");
    assert.equal(created.hasKey, true);
    assert.equal(created.enabled, false);
    assert.equal(repo.getProvider(created.id)?.apiKey, "sk-test-1234567890abcd", "真实密钥只落库不回传");

    const getOne = await providerIdRoute.GET(new Request(`http://yanfield.local/api/providers/${created.id}`), routeCtx({ id: created.id }));
    assert.equal(getOne.status, 200);
    assert.equal((await getOne.json()).apiKey, "");
    const getMissing = await providerIdRoute.GET(new Request("http://yanfield.local/api/providers/nope"), routeCtx({ id: "nope" }));
    assert.equal(getMissing.status, 404);

    // POST 校验
    const noName = await providersRoute.POST(jsonRequest("http://yanfield.local/api/providers", "POST", { kind: "demo" }), routeCtx());
    assert.equal(noName.status, 400);
    assert.match((await noName.json()).error, /服务名称不能为空/);
    const badKind = await providersRoute.POST(
      jsonRequest("http://yanfield.local/api/providers", "POST", { name: "x", kind: "bogus" }),
      routeCtx(),
    );
    assert.equal(badKind.status, 400);
    assert.match((await badKind.json()).error, /服务类型取值不合法/);
    const badModels = await providersRoute.POST(
      jsonRequest("http://yanfield.local/api/providers", "POST", { name: "x", kind: "demo", models: [{ id: 1 }] }),
      routeCtx(),
    );
    assert.equal(badModels.status, 400);
    assert.match((await badModels.json()).error, /models 格式不正确/);
    const badBase = await providersRoute.POST(
      jsonRequest("http://yanfield.local/api/providers", "POST", { name: "x", kind: "deepseek", baseUrl: "ftp://x" }),
      routeCtx(),
    );
    assert.equal(badBase.status, 400);
    assert.match((await badBase.json()).error, /接口地址必须是 HTTP\(S\) 地址/);
    const insecure = await providersRoute.POST(
      jsonRequest("http://yanfield.local/api/providers", "POST", {
        name: "不安全", kind: "deepseek", baseUrl: "http://example.com/v1", apiKey: "sk-remote-123456",
      }),
      routeCtx(),
    );
    assert.equal(insecure.status, 400);
    const insecureBody = await insecure.json();
    assert.match(insecureBody.error, /禁止通过未加密的远程 HTTP 发送 API Key/);
    assert.equal(insecureBody.details?.code, "PROVIDER_INSECURE_HTTP");
    assert.equal(insecureBody.details?.errors?.[0]?.code, "PROVIDER_HTTP_KEY_BLOCKED");
    assert.equal(insecureBody.details?.errors?.[0]?.path, "provider.baseUrl");

    const localHttpRes = await providersRoute.POST(
      jsonRequest("http://yanfield.local/api/providers", "POST", {
        name: "本机模型", kind: "deepseek", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "sk-local-123456789",
      }),
      routeCtx(),
    );
    assert.equal(localHttpRes.status, 201, "本机回环 HTTP 允许携带 Key");
    const localProvider = await localHttpRes.json();
    rememberProvider(localProvider.id);

    // PATCH：名称 / 掩码 key / 换端点必须重填 key / 传新 key 后允许
    const patchName = await providerIdRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/providers/${created.id}`, "PATCH", { name: " 改名 " }),
      routeCtx({ id: created.id }),
    );
    assert.equal(patchName.status, 200);
    assert.equal((await patchName.json()).name, "改名");
    assert.equal(repo.getProvider(created.id)?.apiKey, "sk-test-1234567890abcd");

    const patchMasked = await providerIdRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/providers/${created.id}`, "PATCH", { apiKey: "sk-****abcd" }),
      routeCtx({ id: created.id }),
    );
    assert.equal(patchMasked.status, 200);
    assert.equal((await patchMasked.json()).apiKeyMasked, "sk-****abcd");
    assert.equal(repo.getProvider(created.id)?.apiKey, "sk-test-1234567890abcd", "掩码串不得覆盖真实密钥");

    const patchEndpointNoKey = await providerIdRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/providers/${created.id}`, "PATCH", { baseUrl: "https://api.deepseek.com/v2" }),
      routeCtx({ id: created.id }),
    );
    assert.equal(patchEndpointNoKey.status, 400);
    assert.match((await patchEndpointNoKey.json()).error, /更换接口地址或服务类型需要重新填写 API Key/);
    assert.equal(repo.getProvider(created.id)?.baseUrl, "https://api.deepseek.com", "拒绝后不得落库");

    const patchKindNoKey = await providerIdRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/providers/${created.id}`, "PATCH", { kind: "demo" }),
      routeCtx({ id: created.id }),
    );
    assert.equal(patchKindNoKey.status, 400);

    const patchEndpointWithKey = await providerIdRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/providers/${created.id}`, "PATCH", {
        baseUrl: "https://api.deepseek.com/v2", apiKey: "sk-new-1234567890xyz",
      }),
      routeCtx({ id: created.id }),
    );
    assert.equal(patchEndpointWithKey.status, 200);
    const rotated = await patchEndpointWithKey.json();
    assert.equal(rotated.baseUrl, "https://api.deepseek.com/v2");
    assert.equal(rotated.apiKeyMasked, "sk-****0xyz");
    assert.equal(repo.getProvider(created.id)?.apiKey, "sk-new-1234567890xyz");

    const patchInsecure = await providerIdRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/providers/${created.id}`, "PATCH", {
        baseUrl: "http://example.com/v1", apiKey: "sk-another-123456789",
      }),
      routeCtx({ id: created.id }),
    );
    assert.equal(patchInsecure.status, 400);
    assert.equal((await patchInsecure.json()).details?.code, "PROVIDER_INSECURE_HTTP");

    const patchBadModels = await providerIdRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/providers/${created.id}`, "PATCH", { models: {} }),
      routeCtx({ id: created.id }),
    );
    assert.equal(patchBadModels.status, 400);
    assert.match((await patchBadModels.json()).error, /models 格式不正确/);

    const patchMissing = await providerIdRoute.PATCH(
      jsonRequest("http://yanfield.local/api/providers/nope", "PATCH", { name: "x" }),
      routeCtx({ id: "nope" }),
    );
    assert.equal(patchMissing.status, 404);

    // models 路由：demo 草稿无需网络；stored 改 baseUrl 不换 Key → 400
    const modelsDemo = await providerModelsRoute.POST(
      jsonRequest("http://yanfield.local/api/providers/models", "POST", { kind: "demo" }),
      routeCtx(),
    );
    assert.equal(modelsDemo.status, 200);
    const modelsDemoBody = await modelsDemo.json();
    assert.equal(modelsDemoBody.kind, "demo");
    assert.equal(modelsDemoBody.providerId, null);
    assert.equal(modelsDemoBody.count, modelsDemoBody.models.length);
    assert.ok(modelsDemoBody.models.length >= 2);
    assert.equal(modelsDemoBody.endpoint, "demo");

    const modelsNoKey = await providerModelsRoute.POST(
      jsonRequest("http://yanfield.local/api/providers/models", "POST", { kind: "deepseek", baseUrl: "https://api.deepseek.com" }),
      routeCtx(),
    );
    assert.equal(modelsNoKey.status, 400);
    assert.match((await modelsNoKey.json()).error, /请先填写 API Key，再拉取模型列表/);

    const modelsBadKind = await providerModelsRoute.POST(
      jsonRequest("http://yanfield.local/api/providers/models", "POST", { kind: "bogus" }),
      routeCtx(),
    );
    assert.equal(modelsBadKind.status, 400);
    assert.match((await modelsBadKind.json()).error, /不支持的服务类型/);

    const modelsUnknownStored = await providerModelsRoute.POST(
      jsonRequest("http://yanfield.local/api/providers/models", "POST", { providerId: "nope" }),
      routeCtx(),
    );
    assert.equal(modelsUnknownStored.status, 404);
    assert.match((await modelsUnknownStored.json()).error, /模型服务不存在/);

    const modelsBadJson = await providerModelsRoute.POST(
      new Request("http://yanfield.local/api/providers/models", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{oops",
      }),
      routeCtx(),
    );
    assert.equal(modelsBadJson.status, 400);
    assert.match((await modelsBadJson.json()).error, /请求体不是合法 JSON/);

    const modelsEndpointChanged = await providerModelsRoute.POST(
      jsonRequest("http://yanfield.local/api/providers/models", "POST", {
        providerId: created.id,
        baseUrl: "https://api.deepseek.com/v3",
      }),
      routeCtx(),
    );
    assert.equal(modelsEndpointChanged.status, 400);
    assert.match((await modelsEndpointChanged.json()).error, /更换接口地址或服务类型需要重新填写 API Key/);

    const modelsEndpointChangedMasked = await providerModelsRoute.POST(
      jsonRequest("http://yanfield.local/api/providers/models", "POST", {
        providerId: created.id,
        baseUrl: "https://api.deepseek.com/v3",
        apiKey: "sk-****0xyz",
      }),
      routeCtx(),
    );
    assert.equal(modelsEndpointChangedMasked.status, 400);
    assert.match((await modelsEndpointChangedMasked.json()).error, /更换接口地址或服务类型需要重新填写 API Key/);

    const modelsInsecure = await providerModelsRoute.POST(
      jsonRequest("http://yanfield.local/api/providers/models", "POST", {
        kind: "deepseek",
        baseUrl: "http://example.com/v1",
        apiKey: "sk-remote-123456789",
      }),
      routeCtx(),
    );
    assert.equal(modelsInsecure.status, 400);
    const modelsInsecureBody = await modelsInsecure.json();
    assert.equal(modelsInsecureBody.details?.code, "PROVIDER_INSECURE_HTTP");
    assert.equal(modelsInsecureBody.details?.errors?.[0]?.code, "PROVIDER_HTTP_KEY_BLOCKED");

    // test / balance / harness 路由
    const testMissing = await providerTestRoute.POST(
      new Request("http://yanfield.local/api/providers/nope/test", { method: "POST" }),
      routeCtx({ id: "nope" }),
    );
    assert.equal(testMissing.status, 404);
    const testDemo = await providerTestRoute.POST(
      new Request(`http://yanfield.local/api/providers/${demoProvider.id}/test`, { method: "POST" }),
      routeCtx({ id: demoProvider.id }),
    );
    assert.equal(testDemo.status, 200);
    const testDemoBody = await testDemo.json();
    assert.equal(typeof testDemoBody.ok, "boolean");
    assert.equal(typeof testDemoBody.message, "string");
    assert.equal(typeof testDemoBody.latencyMs, "number");

    const balanceMissing = await providerBalanceRoute.POST(
      new Request("http://yanfield.local/api/providers/nope/balance", { method: "POST" }),
      routeCtx({ id: "nope" }),
    );
    assert.equal(balanceMissing.status, 404);
    const balanceDemo = await providerBalanceRoute.POST(
      new Request(`http://yanfield.local/api/providers/${demoProvider.id}/balance`, { method: "POST" }),
      routeCtx({ id: demoProvider.id }),
    );
    assert.equal(balanceDemo.status, 400);
    assert.match((await balanceDemo.json()).error, /此服务暂未接入官方余额查询/);

    const harnessRes = await providerHarnessRoute.GET(new Request("http://yanfield.local/api/providers/harness"), routeCtx());
    assert.equal(harnessRes.status, 200);
    assert.deepEqual(await harnessRes.json(), { routes: [], current: null, defaultModel: null });

    // DELETE：清理 settings.models 悬空引用
    repo.saveSettings({
      models: {
        chat: { providerId: created.id, model: "deepseek-chat" },
        prose: { providerId: created.id, model: "deepseek-chat" },
      },
    });
    const deleteRes = await providerIdRoute.DELETE(
      new Request(`http://yanfield.local/api/providers/${created.id}`, { method: "DELETE" }),
      routeCtx({ id: created.id }),
    );
    assert.equal(deleteRes.status, 200);
    assert.deepEqual(await deleteRes.json(), { ok: true });
    assert.equal(repo.getProvider(created.id), undefined);
    assert.deepEqual(repo.getSettings().models.chat, { providerId: null, model: "" });
    assert.deepEqual(repo.getSettings().models.prose, { providerId: null, model: "" });
    createdProviderIds = createdProviderIds.filter((id) => id !== created.id);

    const deleteMissing = await providerIdRoute.DELETE(
      new Request("http://yanfield.local/api/providers/nope", { method: "DELETE" }),
      routeCtx({ id: "nope" }),
    );
    assert.equal(deleteMissing.status, 404);

    // 清理本轮额外创建的 Provider
    for (const id of createdProviderIds) {
      if (repo.getProvider(id)) repo.deleteProvider(id);
    }
    createdProviderIds = [];
    console.log("[cr2c] C3 passed (providers CRUD/mask/transport/model-draft/test/balance/harness/delete-cleanup)");
  }

  /* ================================================================
   * C4 backup/export 与 backup/import 路由
   * ============================================================== */
  {
    const demoNovel = repo.listNovels().find((novel) => novel.title === "更漏亭");
    assert.ok(demoNovel, "C4 需要示例作品用于导出");
    const snapshot = await backup.createSnapshot(null, false, {});
    const plainBytes = Buffer.from(backupFile.encodeBackup(snapshot, ""));
    const plainValue = cloneValue(snapshot);
    const fingerprint = sha256Hex(plainBytes);

    // ---- backup/export ----
    const wrongType = await backupExportRoute.POST(
      new Request("http://yanfield.local/api/backup/export", {
        method: "POST", headers: { "content-type": "text/plain" }, body: "{}",
      }),
      routeCtx(),
    );
    assert.equal(wrongType.status, 415);
    assert.match((await wrongType.json()).error, /需要 JSON 请求/);
    const missingType = await backupExportRoute.POST(
      new Request("http://yanfield.local/api/backup/export", { method: "POST", body: "{}" }),
      routeCtx(),
    );
    assert.equal(missingType.status, 415);

    const noScope = await backupExportRoute.POST(
      jsonRequest("http://yanfield.local/api/backup/export", "POST", {}), routeCtx(),
    );
    assert.equal(noScope.status, 400);
    assert.match((await noScope.json()).error, /请选择备份范围/);

    const shortPassword = await backupExportRoute.POST(
      jsonRequest("http://yanfield.local/api/backup/export", "POST", { scope: "all", password: "short" }), routeCtx(),
    );
    assert.equal(shortPassword.status, 400);
    assert.match((await shortPassword.json()).error, /加密备份密码需为 8 至 256 个字符/);

    const longPassword = await backupExportRoute.POST(
      jsonRequest("http://yanfield.local/api/backup/export", "POST", { scope: "all", password: "x".repeat(257) }), routeCtx(),
    );
    assert.equal(longPassword.status, 400);

    const noBooks = await backupExportRoute.POST(
      jsonRequest("http://yanfield.local/api/backup/export", "POST", { scope: "books", novelIds: [] }), routeCtx(),
    );
    assert.equal(noBooks.status, 400);
    assert.match((await noBooks.json()).error, /请至少选择一部作品/);

    const keysNoPassword = await backupExportRoute.POST(
      jsonRequest("http://yanfield.local/api/backup/export", "POST", { scope: "all", includeKeys: true }), routeCtx(),
    );
    assert.equal(keysNoPassword.status, 400);
    assert.match((await keysNoPassword.json()).error, /包含 API Key 的备份必须使用整库范围并设置密码/);

    const booksWithPassword = await backupExportRoute.POST(
      jsonRequest("http://yanfield.local/api/backup/export", "POST", {
        scope: "books", novelIds: [demoNovel.id], password: "12345678",
      }),
      routeCtx(),
    );
    assert.equal(booksWithPassword.status, 400, "单书备份不接受加密密码");

    const badJson = await backupExportRoute.POST(
      new Request("http://yanfield.local/api/backup/export", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{oops",
      }),
      routeCtx(),
    );
    assert.equal(badJson.status, 400);

    const exportBooks = await backupExportRoute.POST(
      jsonRequest("http://yanfield.local/api/backup/export", "POST", { scope: "books", novelIds: [demoNovel.id] }),
      routeCtx(),
    );
    assert.equal(exportBooks.status, 200);
    assert.equal(exportBooks.headers.get("content-type"), "application/octet-stream");
    assert.equal(exportBooks.headers.get("cache-control"), "no-store");
    const exportFileName = exportBooks.headers.get("content-disposition");
    assert.match(exportFileName, /^attachment; filename="yanfield-books-[0-9T-]+Z?\.yanfield"$/);
    const exportedBytes = Buffer.from(await exportBooks.arrayBuffer());
    assert.equal(exportedBytes.subarray(0, 11).toString("utf8"), "YANFIELD-1\n");
    const decodedBooks = backupFile.decodeBackup(exportedBytes, "");
    assert.equal(decodedBooks.encrypted, false);
    assert.equal(decodedBooks.value.scope, "books");
    assert.equal(decodedBooks.value.rows.novels.length, 1);
    assert.equal(decodedBooks.value.rows.novels[0].id, demoNovel.id);

    const exportEncrypted = await backupExportRoute.POST(
      jsonRequest("http://yanfield.local/api/backup/export", "POST", {
        scope: "all", includeKeys: true, password: "cr2c-passphrase",
      }),
      routeCtx(),
    );
    assert.equal(exportEncrypted.status, 200);
    const encryptedBytes = Buffer.from(await exportEncrypted.arrayBuffer());
    assert.equal(encryptedBytes.subarray(0, 21).toString("utf8"), "YANFIELD-1-ENCRYPTED\n");
    const decodedEncrypted = backupFile.decodeBackup(encryptedBytes, "cr2c-passphrase");
    assert.equal(decodedEncrypted.encrypted, true);
    assert.equal(decodedEncrypted.value.scope, "all");
    assert.equal(decodedEncrypted.value.includesKeys, true);

    // ---- backup/import ----
    const importRequest = (form, headers = { "x-yanfield-backup": "1" }) =>
      backupImportRoute.POST(
        new Request("http://yanfield.local/api/backup/import", { method: "POST", headers, body: form }),
        routeCtx(),
      );
    const makeForm = (bytes, fields) => {
      const form = new FormData();
      form.append("file", new File([bytes], "cr2c.yanfield", { type: "application/octet-stream" }));
      for (const [key, value] of Object.entries(fields)) form.append(key, value);
      return form;
    };

    const missingHeaderRes = await importRequest(makeForm(plainBytes, { mode: "preview", password: "", fingerprint }), {});
    assert.equal(missingHeaderRes.status, 415);
    assert.match((await missingHeaderRes.json()).error, /请选择易书备份文件/);

    const wrongContentTypeRes = await backupImportRoute.POST(
      new Request("http://yanfield.local/api/backup/import", {
        method: "POST",
        headers: { "x-yanfield-backup": "1", "content-type": "application/json" },
        body: "{}",
      }),
      routeCtx(),
    );
    assert.equal(wrongContentTypeRes.status, 415);

    const previewRes = await importRequest(makeForm(plainBytes, { mode: "preview", password: "", fingerprint }));
    assert.equal(previewRes.status, 200);
    const previewBody = await previewRes.json();
    assert.equal(previewBody.scope, "all");
    assert.equal(previewBody.includesKeys, false);
    assert.equal(previewBody.schema, db.SCHEMA_VERSION);
    assert.equal(previewBody.targetSchema, db.SCHEMA_VERSION);
    assert.equal(previewBody.fingerprint, fingerprint);
    assert.ok(Array.isArray(previewBody.books));
    assert.ok(previewBody.books.some((book) => book.id === demoNovel.id && book.existing === true));
    assert.equal(previewBody.assetSummary.verified, true);
    assert.deepEqual(previewBody.blockingErrors, []);

    const badModeRes = await importRequest(makeForm(plainBytes, { mode: "destroy", password: "", fingerprint }));
    assert.equal(badModeRes.status, 400);
    assert.match((await badModeRes.json()).error, /备份文件损坏或数据不完整/);

    // 预览：未来 schema 的可解码备份必须降级返回 blockingErrors，而不是抛 409
    const futureValue = cloneValue(plainValue);
    futureValue.schema = db.SCHEMA_VERSION + 1;
    const futureBytes = Buffer.from(backupFile.encodeBackup(futureValue, ""));
    const futureRes = await importRequest(makeForm(futureBytes, {
      mode: "preview", password: "", fingerprint: sha256Hex(futureBytes),
    }));
    assert.equal(futureRes.status, 200, "preview 遇到 BACKUP_* 必须回落 previewDecodedBackup");
    const futureBody = await futureRes.json();
    assert.equal(futureBody.migratable, false);
    assert.equal(futureBody.assetSummary.verified, false);
    assert.ok(Array.isArray(futureBody.blockingErrors) && futureBody.blockingErrors.length > 0);
    assert.ok(futureBody.blockingErrors.some((item) => item.code === "BACKUP_FUTURE_SCHEMA"));

    // 预览：损坏 JSON 结构的备份同样降级
    const brokenValue = cloneValue(plainValue);
    brokenValue.rows.novels = [{ ...brokenValue.rows.novels[0], id: 12345 }];
    const brokenBytes = Buffer.from(backupFile.encodeBackup(brokenValue, ""));
    const brokenPreviewRes = await importRequest(makeForm(brokenBytes, {
      mode: "preview", password: "", fingerprint: sha256Hex(brokenBytes),
    }));
    assert.equal(brokenPreviewRes.status, 200);
    const brokenPreviewBody = await brokenPreviewRes.json();
    assert.equal(brokenPreviewBody.migratable, false);
    assert.equal(brokenPreviewBody.assetSummary.verified, false);
    assert.ok(brokenPreviewBody.blockingErrors.length > 0);

    // 恢复：指纹不匹配
    const restoreWrongFingerprint = await importRequest(makeForm(plainBytes, {
      mode: "restore", password: "", fingerprint: "not-the-fingerprint",
    }));
    assert.equal(restoreWrongFingerprint.status, 409);
    assert.match((await restoreWrongFingerprint.json()).error, /备份文件已变化，请重新预览/);

    // 恢复：工作区锁冲突
    const held = mutationLock.tryAcquireWorkspaceMutationLock("cr2c-hold");
    assert.ok(held, "测试锁必须获取成功");
    try {
      const busyRes = await importRequest(makeForm(plainBytes, {
        mode: "restore", password: "", fingerprint,
      }));
      assert.equal(busyRes.status, 409);
      const busyBody = await busyRes.json();
      assert.match(busyBody.error, /工作区正在恢复或回滚/);
      assert.equal(busyBody.details?.code, "WORKSPACE_BUSY");
      assert.equal(busyBody.details?.errors?.[0]?.code, "WORKSPACE_MUTATION_IN_PROGRESS");
      assert.equal(busyBody.details?.errors?.[0]?.path, "runtime.workspaceLock");

      // 预览不受工作区锁影响
      const lockedPreview = await importRequest(makeForm(plainBytes, { mode: "preview", password: "", fingerprint }));
      assert.equal(lockedPreview.status, 200);
    } finally {
      held.release();
    }
    assert.equal(mutationLock.isWorkspaceMutationLocked(), false, "finally 必须释放锁");

    // 恢复：有活动 AI 流 → WORKSPACE_BUSY / WORKSPACE_BUSY_AI_STREAM
    const activeSse = sse.sseResponse(async function* (signal) {
      await new Promise((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    });
    try {
      assert.equal(sse.hasActiveAiStreams(), true, "活动 SSE 流必须被计入");
      const streamingRes = await importRequest(makeForm(plainBytes, {
        mode: "restore", password: "", fingerprint,
      }));
      assert.equal(streamingRes.status, 409);
      const streamingBody = await streamingRes.json();
      assert.equal(streamingBody.details?.code, "WORKSPACE_BUSY");
      assert.equal(streamingBody.details?.errors?.[0]?.code, "WORKSPACE_BUSY_AI_STREAM");
      assert.match(streamingBody.error, /AI 正在运行/);
    } finally {
      await activeSse.body?.cancel().catch(() => undefined);
      for (let index = 0; index < 100 && sse.hasActiveAiStreams(); index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
    assert.equal(sse.hasActiveAiStreams(), false, "取消活动流后必须归零");
    assert.equal(mutationLock.isWorkspaceMutationLocked(), false, "AI 流冲突后锁必须已释放");

    console.log("[cr2c] C4 passed (backup export/import headers, preview fallback, fingerprint, workspace lock, AI stream)");
  }

  /* ================================================================
   * C5 import/txt、import/apply、export/[novelId]
   * ============================================================== */
  {
    // ---- import/txt ----
    const wrongUpload = await importTxtRoute.POST(
      new Request("http://yanfield.local/api/import/txt", { method: "POST", body: "plain" }),
      routeCtx(),
    );
    assert.equal(wrongUpload.status, 415);
    const wrongUploadBody = await wrongUpload.json();
    assert.equal(wrongUploadBody.details?.code, "IMPORT_UNSUPPORTED_FORMAT");

    const txtForm = new FormData();
    txtForm.append(
      "file",
      new File(["第一章 起风\n\n风从东面来。\n\n第二章 落雨\n\n雨落在青瓦上。"], "分章.txt", { type: "text/plain" }),
    );
    const txtRes = await importTxtRoute.POST(
      new Request("http://yanfield.local/api/import/txt", { method: "POST", body: txtForm }),
      routeCtx(),
    );
    assert.equal(txtRes.status, 200);
    const txtBody = await txtRes.json();
    assert.equal(txtBody.total, 2);
    assert.equal(txtBody.chapters.length, 2);
    assert.equal(txtBody.chapters[0].title, "第一章 起风");
    assert.equal(txtBody.chapters[1].title, "第二章 落雨");
    assert.ok(txtBody.chapters[0].content.includes("风从东面来"));
    assert.deepEqual(Object.keys(txtBody).sort(), ["chapters", "total"]);
    assert.deepEqual(Object.keys(txtBody.chapters[0]).sort(), ["content", "title"]);

    // ---- import/apply ----
    const applyCreate = await importApplyRoute.POST(
      jsonRequest("http://yanfield.local/api/import/apply", "POST", {
        newNovel: { title: " 导入新书 ", genre: " 悬疑 ", synopsis: " 一句简介 " },
        chapters: [
          { title: "第一章", content: "<p>安全<script>alert(1)</script>正文</p>", volumeTitle: "上卷" },
          { title: "第二章", content: "   " },
          { title: "第三章", content: "<p>上卷次章</p>", volumeTitle: "上卷" },
          { title: "第四章", content: "<p>下卷正文</p>", volumeTitle: "下卷" },
        ],
      }),
      routeCtx(),
    );
    assert.equal(applyCreate.status, 201);
    const applied = await applyCreate.json();
    assert.equal(applied.novel.title, "导入新书");
    assert.equal(applied.volumes.length, 2);
    assert.deepEqual(applied.volumes.map((volume) => volume.title), ["上卷", "下卷"]);
    assert.equal(applied.chapters.length, 3);
    assert.deepEqual(applied.chapters.map((chapter) => chapter.title), ["第一章", "第三章", "第四章"]);
    assert.deepEqual(applied.created, { novels: 1, volumes: 2, chapters: 3 });
    assert.equal(applied.volume.id, applied.volumes[0].id);
    const importedTree = repo.getNovelTree(applied.novel.id);
    assert.equal(importedTree.volumes.length, 2);
    const allImportedChapters = importedTree.volumes.flatMap((volume) => volume.chapters);
    assert.equal(allImportedChapters.length, 3);
    assert.ok(!allImportedChapters[0].content.includes("script"), "导入正文必须净化危险标签");
    assert.ok(!allImportedChapters[0].content.includes("alert"));
    assert.ok(allImportedChapters[0].content.includes("安全"));
    assert.ok(allImportedChapters[0].content.includes("正文"));
    const importedNovel = repo.getNovel(applied.novel.id);
    assert.equal(importedNovel.genre, "悬疑");
    assert.equal(importedNovel.synopsis, "一句简介");

    // 追加到已有目标卷
    const targetNovel = repo.createNovel({ title: "追加目标" });
    const targetVolume = repo.createVolume(targetNovel.id, { title: "目标卷" });
    const applyAppend = await importApplyRoute.POST(
      jsonRequest("http://yanfield.local/api/import/apply", "POST", {
        novelId: targetNovel.id,
        targetVolumeId: targetVolume.id,
        chapters: [{ title: "附章", content: "<p>追加正文</p>" }],
      }),
      routeCtx(),
    );
    assert.equal(applyAppend.status, 201);
    const appended = await applyAppend.json();
    assert.equal(appended.novel.id, targetNovel.id);
    assert.equal(appended.volume.id, targetVolume.id);
    assert.equal(appended.volumes.length, 1);
    assert.equal(appended.chapters.length, 1);
    assert.equal(appended.chapters[0].volumeId, targetVolume.id);
    assert.deepEqual(appended.created, { novels: 0, volumes: 0, chapters: 1 });
    assert.equal(repo.getNovelTree(targetNovel.id).volumes.length, 1);

    const conflictRes = await importApplyRoute.POST(
      jsonRequest("http://yanfield.local/api/import/apply", "POST", {
        novelId: targetNovel.id,
        targetVolumeId: targetVolume.id,
        volumeTitle: "另一卷",
        chapters: [{ title: "x", content: "正文" }],
      }),
      routeCtx(),
    );
    assert.equal(conflictRes.status, 409);
    assert.equal((await conflictRes.json()).details?.code, "IMPORT_TARGET_VOLUME_CONFLICT");

    const exclusiveNeither = await importApplyRoute.POST(
      jsonRequest("http://yanfield.local/api/import/apply", "POST", {
        chapters: [{ title: "x", content: "正文" }],
      }),
      routeCtx(),
    );
    assert.equal(exclusiveNeither.status, 400);
    const exclusiveNeitherBody = await exclusiveNeither.json();
    assert.match(exclusiveNeitherBody.error, /novelId 与 newNovel 必须二选一/);
    assert.equal(exclusiveNeitherBody.details?.code, "IMPORT_APPLY_INVALID");

    const exclusiveBoth = await importApplyRoute.POST(
      jsonRequest("http://yanfield.local/api/import/apply", "POST", {
        novelId: targetNovel.id,
        newNovel: { title: "双选" },
        chapters: [{ title: "x", content: "正文" }],
      }),
      routeCtx(),
    );
    assert.equal(exclusiveBoth.status, 400);
    assert.match((await exclusiveBoth.json()).error, /novelId 与 newNovel 必须二选一/);

    const emptyChapters = await importApplyRoute.POST(
      jsonRequest("http://yanfield.local/api/import/apply", "POST", {
        newNovel: { title: "空章" }, chapters: [],
      }),
      routeCtx(),
    );
    assert.equal(emptyChapters.status, 400);
    assert.match((await emptyChapters.json()).error, /chapters 必须是非空数组/);

    const blankTitle = await importApplyRoute.POST(
      jsonRequest("http://yanfield.local/api/import/apply", "POST", {
        newNovel: { title: "空标题" }, chapters: [{ title: "   ", content: "正文" }],
      }),
      routeCtx(),
    );
    assert.equal(blankTitle.status, 400);
    assert.match((await blankTitle.json()).error, /章节标题不能为空/);

    const allBlankContent = await importApplyRoute.POST(
      jsonRequest("http://yanfield.local/api/import/apply", "POST", {
        newNovel: { title: "空内容" }, chapters: [{ title: "标题", content: "   " }],
      }),
      routeCtx(),
    );
    assert.equal(allBlankContent.status, 400);
    assert.match((await allBlankContent.json()).error, /没有可导入的章节内容/);

    const blankNovelTitle = await importApplyRoute.POST(
      jsonRequest("http://yanfield.local/api/import/apply", "POST", {
        newNovel: { title: "  " }, chapters: [{ title: "标题", content: "正文" }],
      }),
      routeCtx(),
    );
    assert.equal(blankNovelTitle.status, 400);
    assert.match((await blankNovelTitle.json()).error, /书名不能为空/);

    const missingNovel = await importApplyRoute.POST(
      jsonRequest("http://yanfield.local/api/import/apply", "POST", {
        novelId: "novel_missing", chapters: [{ title: "标题", content: "正文" }],
      }),
      routeCtx(),
    );
    assert.equal(missingNovel.status, 404);
    assert.equal((await missingNovel.json()).details?.code, "IMPORT_APPLY_INVALID");

    const missingTarget = await importApplyRoute.POST(
      jsonRequest("http://yanfield.local/api/import/apply", "POST", {
        novelId: targetNovel.id, targetVolumeId: "volume_missing", chapters: [{ title: "标题", content: "正文" }],
      }),
      routeCtx(),
    );
    assert.equal(missingTarget.status, 404);
    assert.equal((await missingTarget.json()).details?.code, "IMPORT_TARGET_VOLUME_NOT_FOUND");

    // 事务原子性：新建书后目标卷不属于它 → 整体回滚
    const beforeRollback = repo.listNovels().length;
    const rollbackRes = await importApplyRoute.POST(
      jsonRequest("http://yanfield.local/api/import/apply", "POST", {
        newNovel: { title: "应被回滚" },
        targetVolumeId: targetVolume.id,
        chapters: [{ title: "标题", content: "正文" }],
      }),
      routeCtx(),
    );
    assert.equal(rollbackRes.status, 404);
    assert.equal((await rollbackRes.json()).details?.code, "IMPORT_TARGET_VOLUME_NOT_FOUND");
    assert.equal(repo.listNovels().length, beforeRollback, "失败导入不得留下半成品作品");
    assert.equal(repo.listNovels().some((novel) => novel.title === "应被回滚"), false);

    // 24MiB 上限
    const oversizedRes = await importApplyRoute.POST(
      jsonRequest("http://yanfield.local/api/import/apply", "POST", {
        newNovel: { title: "超大正文" },
        chapters: [{ title: "大章", content: "a".repeat(24 * 1024 * 1024 + 1) }],
      }),
      routeCtx(),
    );
    assert.equal(oversizedRes.status, 413);
    const oversizedBody = await oversizedRes.json();
    assert.match(oversizedBody.error, /已勾选章节正文超过 24MB/);
    assert.equal(oversizedBody.details?.code, "IMPORT_APPLY_TOO_LARGE");
    assert.equal(oversizedBody.details?.limit, 24 * 1024 * 1024);

    // ---- export/[novelId] ----
    const exportNovel = repo.createNovel({
      title: "导出测试书", author: "作者甲", genre: "科幻", synopsis: "一句简介", tags: ["标签一", "标签二"],
    });
    const exportVolume = repo.createVolume(exportNovel.id, { title: "第一卷", summary: "卷摘要一句话" });
    const exportChapter1 = repo.createChapter(exportNovel.id, {
      title: "第一章 开头", volumeId: exportVolume.id, content: "<p>正文甲 <strong>加粗</strong></p>",
    });
    const exportChapter2 = repo.createChapter(exportNovel.id, {
      title: "第二章 承接", volumeId: exportVolume.id, content: "<p>正文乙</p>",
    });
    const exportLoose = repo.createChapter(exportNovel.id, {
      title: "番外", volumeId: null, content: "<p>番外正文</p>",
    });
    repo.updateChapter(exportChapter1.id, { status: "done" });

    // novels.ts 列表汇总
    const summary = novelsLib.listNovelSummaries().find((item) => item.id === exportNovel.id);
    assert.ok(summary, "列表汇总必须包含新作品");
    assert.equal(summary.volumeCount, 1);
    assert.equal(summary.chapterCount, 3);
    assert.equal(summary.doneChapters, 1);
    assert.equal(summary.lastChapterId, exportLoose.id);
    const treeForWordCount = repo.getNovelTree(exportNovel.id);
    const expectedWords = [
      ...treeForWordCount.volumes.flatMap((volume) => volume.chapters),
      ...treeForWordCount.looseChapters,
    ].reduce((sum, chapter) => sum + chapter.wordCount, 0);
    assert.equal(summary.wordCount, expectedWords);

    const exportCall = (query) =>
      exportNovelRoute.GET(
        new Request(`http://yanfield.local/api/export/${exportNovel.id}${query}`),
        routeCtx({ novelId: exportNovel.id }),
      );

    const mdExportRes = await exportCall("?format=md&scope=book");
    assert.equal(mdExportRes.status, 200);
    assert.match(mdExportRes.headers.get("content-type"), /^text\/markdown; charset=utf-8$/);
    assert.equal(mdExportRes.headers.get("cache-control"), "no-store");
    assert.match(mdExportRes.headers.get("content-disposition"), /^attachment; filename="yanfield-\d{8}\.md"; filename\*=UTF-8''/);
    const mdText = await mdExportRes.text();
    assert.ok(mdText.includes("# 导出测试书"));
    assert.ok(mdText.includes("作者：作者甲"));
    assert.ok(mdText.includes("题材：科幻"));
    assert.ok(mdText.includes("标签：标签一 / 标签二"));
    assert.ok(mdText.includes("> 一句简介"));
    assert.ok(mdText.includes("## 第一卷"));
    assert.ok(mdText.includes("### 第一章 开头"));
    assert.ok(mdText.includes("正文甲"));
    assert.ok(mdText.includes("正文乙"));
    assert.ok(mdText.includes("未分卷章节"));
    assert.ok(mdText.includes("### 番外"));
    assert.ok(mdText.endsWith("\n"));

    const txtExportRes = await exportCall(`?format=txt&scope=chapter&id=${exportChapter2.id}`);
    assert.equal(txtExportRes.status, 200);
    assert.match(txtExportRes.headers.get("content-type"), /^text\/plain; charset=utf-8$/);
    const txtText = await txtExportRes.text();
    assert.ok(txtText.startsWith("导出测试书"));
    assert.ok(txtText.includes("作者：作者甲"));
    assert.ok(txtText.includes("简介"));
    assert.ok(txtText.includes("第二章 承接"));
    assert.ok(txtText.includes("正文乙"));
    assert.ok(!txtText.includes("正文甲"), "单章导出不得混入其他章节");

    const volumeRes = await exportCall(`?format=md&scope=volume&id=${exportVolume.id}`);
    assert.equal(volumeRes.status, 200);
    const volumeText = await volumeRes.text();
    assert.ok(volumeText.includes("## 第一卷"));
    assert.ok(volumeText.includes("> 卷摘要一句话"));
    assert.ok(volumeText.includes("### 第一章 开头"));
    assert.ok(volumeText.includes("### 第二章 承接"));
    assert.ok(!volumeText.includes("番外"));

    const looseRes = await exportCall(`?format=md&scope=chapter&id=${exportLoose.id}`);
    assert.equal(looseRes.status, 200);
    assert.ok((await looseRes.text()).includes("## 番外"));

    const epubRes = await exportCall("?format=epub&scope=book");
    assert.equal(epubRes.status, 200);
    assert.equal(epubRes.headers.get("content-type"), "application/epub+zip");
    assert.match(epubRes.headers.get("content-disposition"), /^attachment; filename="yanfield\.epub"; filename\*=UTF-8''.*\.epub$/);
    const epubBytes = Buffer.from(await epubRes.arrayBuffer());
    assert.equal(epubBytes[0], 0x50);
    assert.equal(epubBytes[1], 0x4b);

    const invalidFormat = await exportCall("?format=pdf");
    assert.equal(invalidFormat.status, 400);
    assert.match((await invalidFormat.json()).error, /format 仅支持 md、txt 或 epub/);
    const invalidScopeMd = await exportCall("?format=md&scope=range");
    assert.equal(invalidScopeMd.status, 400);
    assert.match((await invalidScopeMd.json()).error, /scope 仅支持 book、volume 或 chapter/);
    const invalidScopeEpub = await exportCall("?format=epub&scope=bad");
    assert.equal(invalidScopeEpub.status, 400);
    assert.match((await invalidScopeEpub.json()).error, /scope 仅支持 book、volume、chapter 或 range/);
    const missingVolumeId = await exportCall("?format=md&scope=volume");
    assert.equal(missingVolumeId.status, 400);
    assert.match((await missingVolumeId.json()).error, /导出分卷需要提供 id（卷 ID）/);
    const missingChapterId = await exportCall("?format=txt&scope=chapter");
    assert.equal(missingChapterId.status, 400);
    assert.match((await missingChapterId.json()).error, /导出单章需要提供 id（章节 ID）/);
    const unknownVolume = await exportCall("?format=md&scope=volume&id=volume_missing");
    assert.equal(unknownVolume.status, 404);
    const unknownChapter = await exportCall("?format=md&scope=chapter&id=chapter_missing");
    assert.equal(unknownChapter.status, 404);
    const unknownNovel = await exportNovelRoute.GET(
      new Request("http://yanfield.local/api/export/novel_missing"),
      routeCtx({ novelId: "novel_missing" }),
    );
    assert.equal(unknownNovel.status, 404);
    assert.match((await unknownNovel.json()).error, /作品不存在/);

    console.log("[cr2c] C5 passed (import/txt, import/apply atomic+limits, export md/txt/epub)");
  }

  console.log("[cr2c] ALL GROUPS PASSED");
} finally {
  try {
    db.closeDatabase();
  } catch {
    /* 已关闭 */
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
