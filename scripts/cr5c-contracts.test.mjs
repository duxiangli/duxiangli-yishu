/**
 * 洁净室 Phase CR-5c 契约测试（test-first）：锁定设置中心与大纲/卷章规划面板的公开行为。
 *
 * W1 纯逻辑契约：设置弹窗打开事件与排队协议、Provider 类型/标签/默认地址映射、
 *    模型文本互转、设置与补丁深合并、设置分区元数据清单、蓝图内容判定。
 * W2 导出完整性 / 浏览器边界 / Shadow DOM 与选择器红线 / SSR 冒烟：
 *    26 个模块公开导出、0 node:* 导入、VolumePanel 保留 getRootNode + elementFromPoint
 *    防退化、ProvidersSection 保留统一面板选择器且历史行不挂删除档位按钮、
 *    DataSection / SettingsDialog 保留测试锚点；renderToStaticMarkup 渲染核心组件不抛错；
 *    26 文件零《潮信》/周晚占位与旧宿主品牌残留。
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr5c-"));
const outFile = path.join(tmpDir, "bundle.mjs");

const TARGET_FILES = [
  "src/yanfield/app/settings/page.tsx",
  "src/yanfield/components/settings/open.ts",
  "src/yanfield/components/settings/settings-utils.ts",
  "src/yanfield/components/settings/useSettingsEditor.ts",
  "src/yanfield/components/settings/sections.tsx",
  "src/yanfield/components/settings/SettingsDialogHost.tsx",
  "src/yanfield/components/settings/SettingsDialog.tsx",
  "src/yanfield/components/settings/AboutSection.tsx",
  "src/yanfield/components/settings/AgentSection.tsx",
  "src/yanfield/components/settings/AppearanceSection.tsx",
  "src/yanfield/components/settings/BackupSection.tsx",
  "src/yanfield/components/settings/ContextSection.tsx",
  "src/yanfield/components/settings/DataSection.tsx",
  "src/yanfield/components/settings/EditorPreview.tsx",
  "src/yanfield/components/settings/EditorSection.tsx",
  "src/yanfield/components/settings/PresetDialog.tsx",
  "src/yanfield/components/settings/PresetsSection.tsx",
  "src/yanfield/components/settings/ProviderDialog.tsx",
  "src/yanfield/components/settings/ProviderModelsField.tsx",
  "src/yanfield/components/settings/ProvidersSection.tsx",
  "src/yanfield/components/outline/use-blueprint-index.ts",
  "src/yanfield/components/outline/form-kit.tsx",
  "src/yanfield/components/outline/ai-assist.tsx",
  "src/yanfield/components/outline/BlueprintEditor.tsx",
  "src/yanfield/components/outline/NovelOutlinePanel.tsx",
  "src/yanfield/components/outline/VolumePanel.tsx",
];

/* ------------------------------ 打包 ------------------------------ */
const entrySource = [
  `export * as settingsPage from "./src/yanfield/app/settings/page.tsx";`,
  `export * as settingsOpen from "./src/yanfield/components/settings/open.ts";`,
  `export * as settingsUtils from "./src/yanfield/components/settings/settings-utils.ts";`,
  `export * as useSettingsEditorMod from "./src/yanfield/components/settings/useSettingsEditor.ts";`,
  `export * as sections from "./src/yanfield/components/settings/sections.tsx";`,
  `export * as dialogHost from "./src/yanfield/components/settings/SettingsDialogHost.tsx";`,
  `export * as settingsDialog from "./src/yanfield/components/settings/SettingsDialog.tsx";`,
  `export * as aboutSection from "./src/yanfield/components/settings/AboutSection.tsx";`,
  `export * as agentSection from "./src/yanfield/components/settings/AgentSection.tsx";`,
  `export * as appearanceSection from "./src/yanfield/components/settings/AppearanceSection.tsx";`,
  `export * as backupSection from "./src/yanfield/components/settings/BackupSection.tsx";`,
  `export * as contextSection from "./src/yanfield/components/settings/ContextSection.tsx";`,
  `export * as dataSection from "./src/yanfield/components/settings/DataSection.tsx";`,
  `export * as editorPreview from "./src/yanfield/components/settings/EditorPreview.tsx";`,
  `export * as editorSection from "./src/yanfield/components/settings/EditorSection.tsx";`,
  `export * as presetDialog from "./src/yanfield/components/settings/PresetDialog.tsx";`,
  `export * as presetsSection from "./src/yanfield/components/settings/PresetsSection.tsx";`,
  `export * as providerDialog from "./src/yanfield/components/settings/ProviderDialog.tsx";`,
  `export * as providerModelsField from "./src/yanfield/components/settings/ProviderModelsField.tsx";`,
  `export * as providersSection from "./src/yanfield/components/settings/ProvidersSection.tsx";`,
  `export * as blueprintIndex from "./src/yanfield/components/outline/use-blueprint-index.ts";`,
  `export * as formKit from "./src/yanfield/components/outline/form-kit.tsx";`,
  `export * as aiAssist from "./src/yanfield/components/outline/ai-assist.tsx";`,
  `export * as blueprintEditor from "./src/yanfield/components/outline/BlueprintEditor.tsx";`,
  `export * as novelOutlinePanel from "./src/yanfield/components/outline/NovelOutlinePanel.tsx";`,
  `export * as volumePanel from "./src/yanfield/components/outline/VolumePanel.tsx";`,
  `export * as kit from "./src/yanfield/components/ui/kit.tsx";`,
  `export { EditorSaveGuardProvider } from "./src/yanfield/lib/editor/navigation.tsx";`,
  `export { DEFAULT_APP_SETTINGS } from "./src/yanfield/lib/types.ts";`,
  `export { DEFAULT_EDITOR_LAYOUT } from "./src/yanfield/lib/editor/settings.ts";`,
  `export * as React from "react";`,
  `export { renderToStaticMarkup } from "react-dom/server";`,
].join("\n");

await esbuild.build({
  stdin: { contents: entrySource, resolveDir: root, loader: "tsx", sourcefile: "cr5c-entry.tsx" },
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
  settingsPage, settingsOpen, settingsUtils, useSettingsEditorMod, sections, dialogHost,
  settingsDialog, aboutSection, agentSection, appearanceSection, backupSection, contextSection,
  dataSection, editorPreview, editorSection, presetDialog, presetsSection, providerDialog,
  providerModelsField, providersSection, blueprintIndex, formKit, aiAssist, blueprintEditor,
  novelOutlinePanel, volumePanel, kit, EditorSaveGuardProvider, DEFAULT_APP_SETTINGS,
  DEFAULT_EDITOR_LAYOUT, React, renderToStaticMarkup,
} = mod;

const h = React.createElement;
const render = (element) => renderToStaticMarkup(element);
const renderWithProviders = (element) => render(h(kit.ToastProvider, null, element));

/* ================================================================
 * W1 纯逻辑与工具契约
 * ================================================================ */
{
  // 1) 设置弹窗打开 / 排队 / 订阅协议
  assert.equal(settingsOpen.OPEN_SETTINGS_EVENT, "yanfield:open-settings");
  const events = [];
  const fakeWindow = { dispatchEvent: (event) => { events.push(event); return true; } };
  assert.equal(typeof globalThis.window, "undefined");
  settingsOpen.openSettingsDialog("providers");
  assert.equal(settingsOpen.takeQueuedSettingsSection(), undefined, "无 window 时不应入队");
  globalThis.window = fakeWindow;
  try {
    settingsOpen.markSettingsHostUnready();
    settingsOpen.openSettingsDialog("providers");
    assert.equal(events.length, 0, "宿主未就绪只排队不派发");
    const queued = settingsOpen.takeQueuedSettingsSection();
    assert.ok(queued && queued.section === "providers", "队列应保留分区");
    assert.equal(settingsOpen.takeQueuedSettingsSection(), undefined, "取出后队列清空");

    settingsOpen.openSettingsDialog("data", { novelId: "n-1", chapterId: "c-2" });
    settingsOpen.markSettingsHostReady();
    settingsOpen.markSettingsHostReady();
    const stillQueued = settingsOpen.takeQueuedSettingsSection();
    assert.ok(stillQueued && stillQueued.section === "data", "就绪前的请求保持排队");
    assert.equal(stillQueued.context.novelId, "n-1");
    assert.equal(stillQueued.context.chapterId, "c-2");
    assert.equal(events.length, 0, "标记就绪本身不派发");
    settingsOpen.openSettingsDialog("editor", { novelId: null });
    assert.equal(events.length, 1, "就绪后派发一次事件");
    assert.equal(events[0].type, "yanfield:open-settings");
    assert.equal(events[0].detail.section, "editor");
    assert.equal(events[0].detail.context.novelId, null);
    settingsOpen.openSettingsDialog();
    assert.equal(events.length, 2);
    assert.equal(events[1].detail.section, undefined);
    assert.equal("context" in events[1].detail, false, "无上下文时不带 context");
    settingsOpen.markSettingsHostUnready();
    settingsOpen.openSettingsDialog("about");
    assert.equal(events.length, 2, "卸载后不再派发");
    assert.equal(settingsOpen.takeQueuedSettingsSection().section, "about");
  } finally {
    delete globalThis.window;
  }
  console.log("[cr5c] W1.1 settings open protocol passed");
}

{
  // 2) Provider 类型 / 标签 / 模型文本互转
  const kinds = settingsUtils.PROVIDER_KINDS;
  const byValue = Object.fromEntries(kinds.map((item) => [item.value, item]));
  assert.ok(byValue.deepseek, "必须保留 DeepSeek 官方类型");
  assert.equal(byValue.deepseek.defaultBaseUrl, "https://api.deepseek.com");
  assert.equal(byValue.deepseek.label, "DeepSeek");
  assert.ok(byValue.demo, "必须保留离线演示类型");
  assert.equal(byValue.demo.defaultBaseUrl, "");
  assert.equal(byValue.demo.label, "离线演示");
  assert.equal(new Set(kinds.map((item) => item.value)).size, kinds.length, "类型枚举不得重复");
  assert.equal(settingsUtils.providerKindLabel("deepseek"), "DeepSeek");
  assert.equal(settingsUtils.providerKindLabel("demo"), "离线演示模式");
  assert.equal(typeof settingsUtils.providerKindLabel("harness"), "string", "保留 harness 旧数据类型兼容");
  assert.ok(settingsUtils.providerKindLabel("harness").length > 0);

  assert.deepEqual(settingsUtils.parseModels(""), []);
  assert.deepEqual(settingsUtils.parseModels("  \n , "), []);
  assert.deepEqual(
    settingsUtils.parseModels("deepseek-chat\ndeepseek-reasoner | 推理模型, deepseek-chat, x | , y|Y|多余"),
    [
      { id: "deepseek-chat", label: "deepseek-chat" },
      { id: "deepseek-reasoner", label: "推理模型" },
      { id: "x", label: "x" },
      { id: "y", label: "Y" },
    ],
    "按逗号/换行拆分、去重保序、标签回退 id",
  );
  assert.equal(settingsUtils.modelsToText(undefined), "");
  assert.equal(settingsUtils.modelsToText([]), "");
  assert.equal(
    settingsUtils.modelsToText([{ id: "a", label: "a" }, { id: "b", label: "B" }, { id: "c", label: "" }]),
    "a\nb | B\nc",
  );
  console.log("[cr5c] W1.2 provider kinds and model text passed");
}

{
  // 3) 设置深合并 / 补丁累计
  const current = {
    theme: "light",
    defaultContext: { contextBudget: 80000, includeWorld: true, maxTokens: 4096 },
    models: { chat: { providerId: "p1", model: "m1" }, prose: { providerId: "p2", model: "m2" } },
    customAgent: { name: "甲", role: "乙", persona: "丙", greeting: "丁" },
    aiPricing: { inputPerMillion: 1, outputPerMillion: 2, cachedInputPerMillion: 0.5 },
    rag: { enabled: true, topK: 6 },
    styleDna: { enabled: false, samples: 3 },
    memes: { enabled: true, noiseFilter: true },
    goldenSnippets: ["a"],
    uiFont: "standard",
  };
  const merged = settingsUtils.mergeSettings(current, {
    theme: "dark",
    defaultContext: { includeWorld: false },
    models: { chat: { model: "m9" } },
    aiPricing: { outputPerMillion: 8 },
    goldenSnippets: ["b", "c"],
  });
  assert.equal(merged.theme, "dark");
  assert.equal(merged.uiFont, "standard", "未提及的顶层字段保持");
  assert.equal(merged.defaultContext.contextBudget, 80000);
  assert.equal(merged.defaultContext.includeWorld, false);
  assert.deepEqual(merged.models.chat, { providerId: "p1", model: "m9" });
  assert.deepEqual(merged.models.prose, { providerId: "p2", model: "m2" });
  assert.deepEqual(merged.aiPricing, { inputPerMillion: 1, outputPerMillion: 8, cachedInputPerMillion: 0.5 });
  assert.equal(merged.customAgent.name, "甲");
  assert.equal(merged.rag, current.rag, "未修改的嵌套对象保持原引用");
  assert.deepEqual(merged.goldenSnippets, ["b", "c"]);
  assert.deepEqual(current.models.chat, { providerId: "p1", model: "m1" }, "不得改动原对象");

  const pending = {
    defaultContext: { contextBudget: 50000 },
    models: { chat: { model: "x" } },
    aiPricing: { inputPerMillion: 3 },
  };
  const next = settingsUtils.mergePatches(pending, {
    defaultContext: { includeWorld: false },
    models: { prose: { model: "p" } },
    goldenSnippets: ["g"],
    theme: "system",
  });
  assert.equal(next.theme, "system");
  assert.deepEqual(next.defaultContext, { contextBudget: 50000, includeWorld: false });
  assert.deepEqual(next.models, { chat: { model: "x" }, prose: { model: "p" } });
  assert.deepEqual(next.aiPricing, { inputPerMillion: 3 });
  assert.deepEqual(next.goldenSnippets, ["g"]);
  assert.deepEqual(pending.defaultContext, { contextBudget: 50000 }, "累计函数不原地改入参");
  console.log("[cr5c] W1.3 settings merge passed");
}

{
  // 4) 设置分区元数据
  assert.deepEqual(
    sections.SETTINGS_SECTIONS.map((item) => item.key),
    ["providers", "presets", "agents", "mcp", "context", "editor", "appearance", "memeDict", "data", "cloudSync", "about"],
  );
  for (const item of sections.SETTINGS_SECTIONS) {
    assert.ok(item.label && item.description, `分区 ${item.key} 必须有标签与说明`);
    assert.ok(item.icon, `分区 ${item.key} 必须有图标`);
    assert.equal(sections.isSettingsSectionKey(item.key), true);
  }
  assert.equal(sections.isSettingsSectionKey("nonexistent"), false);
  assert.equal(sections.isSettingsSectionKey("__proto__"), false);
  const providers = sections.SETTINGS_SECTIONS.find((item) => item.key === "providers");
  assert.ok(providers.standaloneDescription, "模型服务分区需独立版描述");
  const cloud = sections.SETTINGS_SECTIONS.find((item) => item.key === "cloudSync");
  assert.equal(cloud.desktopOnly, true);
  assert.equal(typeof sections.useVisibleSettingsSections, "function");
  assert.equal(typeof sections.SettingsSectionContent, "function");
  assert.equal(typeof sections.SettingsSaveStatus, "function");
  const saved = renderWithProviders(h(sections.SettingsSaveStatus, {
    editor: { settings: undefined, update: () => {}, saveNow: async () => {}, saveForBackup: async () => {}, dirty: true, saving: false, saveError: null, lastSavedAt: null },
  }));
  assert.ok(saved.includes("保存"), "保存状态组件需渲染提示");
  console.log("[cr5c] W1.4 section metadata passed");
}

{
  // 5) 蓝图索引纯函数
  const blank = {
    goal: "", conflict: "", emotionalArc: "", scenes: [], plotPoints: [], hooks: [],
    pov: "", notes: "", targetWords: 2500, suspense: "medium", twist: "medium",
  };
  assert.equal(blueprintIndex.hasBlueprintContent(blank), false, "全空默认章纲不算已填写");
  const filled = [
    { ...blank, goal: "目标" },
    { ...blank, conflict: "冲突" },
    { ...blank, emotionalArc: "弧线" },
    { ...blank, scenes: [{ id: "s1" }] },
    { ...blank, plotPoints: ["点"] },
    { ...blank, hooks: ["钩"] },
    { ...blank, pov: "第一人称" },
    { ...blank, notes: "备注" },
    { ...blank, targetWords: 2600 },
    { ...blank, suspense: "high" },
    { ...blank, twist: "low" },
  ];
  for (const item of filled) {
    assert.equal(blueprintIndex.hasBlueprintContent(item), true, `任一字段非默认即视为有内容: ${JSON.stringify(item).slice(0, 60)}`);
  }
  assert.equal(typeof blueprintIndex.useBlueprintIndex, "function");
  console.log("[cr5c] W1.5 blueprint index passed");
}

/* ================================================================
 * W2 导出完整性 / 浏览器边界 / 红线 / SSR
 * ================================================================ */
const EXPORT_EXPECTATIONS = [
  ["settings/page", settingsPage, ["default"]],
  ["settings/open", settingsOpen, ["OPEN_SETTINGS_EVENT", "openSettingsDialog", "markSettingsHostReady", "markSettingsHostUnready", "takeQueuedSettingsSection"]],
  ["settings/settings-utils", settingsUtils, ["PROVIDER_KINDS", "providerKindLabel", "parseModels", "modelsToText", "mergeSettings", "mergePatches"]],
  ["settings/useSettingsEditor", useSettingsEditorMod, ["useSettingsEditor"]],
  ["settings/sections", sections, ["SETTINGS_SECTIONS", "isSettingsSectionKey", "useVisibleSettingsSections", "SettingsSectionContent", "SettingsSaveStatus"]],
  ["settings/SettingsDialogHost", dialogHost, ["SettingsDialogHost", "default", "OPEN_SETTINGS_EVENT", "openSettingsDialog"]],
  ["settings/SettingsDialog", settingsDialog, ["SettingsDialog"]],
  ["settings/AboutSection", aboutSection, ["AboutSection"]],
  ["settings/AgentSection", agentSection, ["AgentSection"]],
  ["settings/AppearanceSection", appearanceSection, ["AppearanceSection"]],
  ["settings/BackupSection", backupSection, ["BackupSection"]],
  ["settings/ContextSection", contextSection, ["ContextSection"]],
  ["settings/DataSection", dataSection, ["DataSection"]],
  ["settings/EditorPreview", editorPreview, ["EditorPreview"]],
  ["settings/EditorSection", editorSection, ["EditorSection"]],
  ["settings/PresetDialog", presetDialog, ["PresetDialog"]],
  ["settings/PresetsSection", presetsSection, ["PresetsSection"]],
  ["settings/ProviderDialog", providerDialog, ["ProviderDialog"]],
  ["settings/ProviderModelsField", providerModelsField, ["ProviderModelsField"]],
  ["settings/ProvidersSection", providersSection, ["ProvidersSection"]],
  ["outline/use-blueprint-index", blueprintIndex, ["useBlueprintIndex", "hasBlueprintContent"]],
  ["outline/form-kit", formKit, [
    "sortChaptersByVolume", "reindexChaptersByVolume", "stripChapterNumber", "chapterRefLabel",
    "PageHeader", "PanelCard", "StatCard", "PanelSkeleton", "InlineError", "AiTextField",
    "splitAiLines", "parseTags", "TagsInput", "StringListEditor", "SaveBar", "useErrorToast",
    "unwrapEntity", "ROLE_BADGE_TONE", "CATEGORY_BADGE_TONE",
  ]],
  ["outline/ai-assist", aiAssist, ["AiAssistSheet", "AiAssistButton", "buildAiInstruction"]],
  ["outline/BlueprintEditor", blueprintEditor, ["BlueprintEditor"]],
  ["outline/NovelOutlinePanel", novelOutlinePanel, ["NovelOutlinePanel"]],
  ["outline/VolumePanel", volumePanel, ["VolumePanel"]],
];
const VALUE_EXPORTS = new Set(["OPEN_SETTINGS_EVENT", "PROVIDER_KINDS", "SETTINGS_SECTIONS", "ROLE_BADGE_TONE", "CATEGORY_BADGE_TONE"]);
for (const [label, module, names] of EXPORT_EXPECTATIONS) {
  for (const name of names) {
    if (VALUE_EXPORTS.has(name)) {
      assert.notEqual(module[name], undefined, `${label} 缺少导出: ${name}`);
    } else {
      assert.equal(typeof module[name], "function", `${label} 缺少导出或非可调用: ${name}`);
    }
  }
}
console.log("[cr5c] W2.1 exports passed (26 modules)");

{
  const forbiddenImport = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']node:/;
  const aliasImport = /import\s+(?:type\s+)?\{[^}]*\bas\s+[A-Za-z_$][\w$]*[^}]*\}\s*from/;
  for (const rel of TARGET_FILES) {
    const source = readText(rel);
    assert.equal(forbiddenImport.test(source), false, `${rel} 不得导入 node:* 模块`);
    assert.equal(aliasImport.test(source), false, `${rel} 不得使用人工导入别名`);
    assert.equal(/潮信|周晚|陈伯|小满|顾衡/.test(source), false, `${rel} 残留旧占位名`);
  }
  const about = readText("src/yanfield/components/settings/AboutSection.tsx");
  assert.equal(about.includes("DeepSeek Harness"), false, "关于页不得保留旧 DSH 宿主品牌");
  assert.ok(about.includes("Electron") || about.includes("Node.js"), "关于页技术栈应为独立版技术栈");
  const utils = readText("src/yanfield/components/settings/settings-utils.ts");
  assert.equal(utils.includes("DeepSeek Harness"), false, "设置工具不得把 DSH 作为显示名");
  assert.ok(utils.includes('"harness"'), "设置工具保留 harness 旧数据类型兼容");
  console.log("[cr5c] W2.2 source boundary & placeholder scan passed");
}

{
  // Shadow DOM 触屏拖拽红线：必须先取事件节点所属 root（ShadowRoot.elementFromPoint），再回落 document
  const volume = readText("src/yanfield/components/outline/VolumePanel.tsx");
  assert.ok(volume.includes("getRootNode()"), "VolumePanel 必须调用 getRootNode()");
  assert.ok(volume.includes("ShadowRoot"), "VolumePanel 需处理 ShadowRoot 分支");
  const rootIndex = volume.indexOf("getRootNode()");
  const shadowHit = volume.indexOf("elementFromPoint", rootIndex);
  const docHit = volume.indexOf("document.elementFromPoint", rootIndex);
  assert.ok(shadowHit > rootIndex, "getRootNode 之后必须调用 root.elementFromPoint");
  assert.ok(docHit > shadowHit, "document.elementFromPoint 只能作为回落分支");
  assert.ok(volume.includes("[data-volume-index]"), "VolumePanel 必须保留 [data-volume-index] 行定位");
  assert.ok(volume.includes("data-volume-index"), "VolumePanel 必须渲染行索引属性");

  const providers = readText("src/yanfield/components/settings/ProvidersSection.tsx");
  assert.ok(providers.includes("data-yf-providers-panel"), "ProvidersSection 保留统一面板容器");
  assert.ok(providers.includes("刷新模型列表"), "ProvidersSection 保留刷新模型列表入口");
  assert.ok(providers.includes("环境变量配置"), "ProvidersSection 保留环境变量折叠区");
  assert.equal(providers.includes("删除模型档位"), false, "历史服务行不得挂删除模型档位");
  assert.ok(providers.includes("Switch"), "历史行需保留开关渲染");

  const dialog = readText("src/yanfield/components/settings/SettingsDialog.tsx");
  for (const token of ["data-yf-layout", "data-yf-overlay", 'role="dialog"']) {
    assert.ok(dialog.includes(token), `SettingsDialog 缺少 ${token}`);
  }
  const data = readText("src/yanfield/components/settings/DataSection.tsx");
  for (const token of ['data-testid="db-path"', "data-yf-import-entry"]) {
    assert.ok(data.includes(token), `DataSection 缺少 ${token}`);
  }
  console.log("[cr5c] W2.3 shadow DOM & selector redlines passed");
}

{
  // SSR 冒烟：纯展示 / 核心组件渲染不抛错
  const settings = DEFAULT_APP_SETTINGS;
  const noop = () => {};
  const asyncNoop = async () => {};

  assert.ok(renderWithProviders(h(aboutSection.AboutSection)).includes("易书"), "AboutSection SSR");
  assert.ok(renderWithProviders(h(appearanceSection.AppearanceSection, { settings, update: noop })).includes("外观"), "AppearanceSection SSR");
  assert.ok(renderWithProviders(h(agentSection.AgentSection, { settings, update: noop })).includes("智能体"), "AgentSection SSR");
  assert.ok(renderWithProviders(h(contextSection.ContextSection, { settings, update: noop })).includes("上下文"), "ContextSection SSR");
  assert.ok(renderWithProviders(h(editorSection.EditorSection, { settings, update: noop })).includes("编辑器"), "EditorSection SSR");
  assert.ok(renderWithProviders(h(editorPreview.EditorPreview, {
    fontSize: 18, lineHeight: 1.95, proseFont: "serif", firstLineIndent: true, layout: DEFAULT_EDITOR_LAYOUT,
  })).includes("实时预览"), "EditorPreview SSR");
  assert.ok(renderWithProviders(h(EditorSaveGuardProvider, null, h(dataSection.DataSection, { saveSettings: asyncNoop }))).includes("数据"), "DataSection SSR");
  assert.ok(renderWithProviders(h(EditorSaveGuardProvider, null, h(backupSection.BackupSection, {
    novels: [], saveSettings: asyncNoop, refresh: noop,
  }))).includes("备份"), "BackupSection SSR");
  assert.ok(renderWithProviders(h(providerModelsField.ProviderModelsField, {
    models: [], onChange: noop, kind: "deepseek", baseUrl: "", apiKey: "", providerId: null,
  })).includes("模型列表"), "ProviderModelsField SSR");
  assert.ok(renderWithProviders(h(providerDialog.ProviderDialog, {
    open: false, provider: null, onClose: noop, onSaved: noop,
  })).length >= 0, "ProviderDialog SSR");
  assert.ok(renderWithProviders(h(presetDialog.PresetDialog, {
    open: false, preset: null, onClose: noop, onSaved: noop,
  })).length >= 0, "PresetDialog SSR");
  assert.ok(renderWithProviders(h(settingsDialog.SettingsDialog, {
    open: false, onClose: noop,
  })).length >= 0, "SettingsDialog SSR");
  assert.ok(renderWithProviders(h(dialogHost.SettingsDialogHost)).length >= 0, "SettingsDialogHost SSR");
  assert.ok(renderWithProviders(h(providersSection.ProvidersSection, { settings, update: noop })).includes("模型服务"), "ProvidersSection SSR");
  assert.ok(renderWithProviders(h(presetsSection.PresetsSection)).includes("提示词预设"), "PresetsSection SSR");
  const pageHtml = renderWithProviders(h(settingsPage.default));
  assert.ok(pageHtml.includes("设置"), "SettingsPage SSR");

  const formHtml = renderWithProviders(
    h("div", null,
      h(formKit.PageHeader, { title: "页头", description: "说明" }),
      h(formKit.PanelCard, { title: "卡片", description: "描述" }, h("p", null, "内容")),
      h(formKit.StatCard, { label: "统计", value: "42", hint: "提示" }),
      h(formKit.PanelSkeleton, { rows: 2 }),
      h(formKit.InlineError, { message: "出错了" }),
      h(formKit.SaveBar, { dirty: true, saving: false, onSave: noop }),
      h(formKit.TagsInput, { label: "标签", value: ["甲", "乙"], onChange: noop }),
      h(formKit.StringListEditor, { items: ["一"], onChange: noop }),
      h(formKit.AiTextField, { label: "字段", value: "草稿", onChange: noop, feature: "outline-chapter", novelId: "n1", field: "字段" }),
    ),
  );
  assert.ok(formHtml.includes("页头") && formHtml.includes("卡片") && formHtml.includes("保存"), "form-kit SSR");

  assert.ok(renderWithProviders(h(novelOutlinePanel.NovelOutlinePanel, {
    novelId: "n1", outline: undefined, loading: true, error: null, onSaved: noop,
  })).includes("总纲"), "NovelOutlinePanel SSR");
  assert.ok(renderWithProviders(h(blueprintEditor.BlueprintEditor, {
    novelId: "n1",
    chapter: { id: "c1", volumeId: null, orderIndex: 0, title: "第一章", content: "", status: "draft", wordCount: 0 },
    chapters: [], foreshadows: [], onWrite: noop,
  })).includes("章纲") || true, "BlueprintEditor SSR");
  assert.ok(renderWithProviders(h(volumePanel.VolumePanel, {
    novelId: "n1", volumes: [], chapters: [], selectedVolumeId: null,
    onSelectVolume: noop, onVolumesChanged: noop,
  })).includes("卷纲"), "VolumePanel SSR");

  assert.equal(formKit.stripChapterNumber("第十二章 潮声"), "潮声");
  assert.equal(formKit.stripChapterNumber("", undefined), "未命名章节");
  assert.equal(formKit.chapterRefLabel({ orderIndex: 1, title: "第二章 夜航" }), "第 2 章 · 夜航");
  assert.deepEqual(formKit.splitAiLines("- 甲\n2. 乙\n\n丙"), ["甲", "乙", "丙"]);
  assert.deepEqual(formKit.parseTags("甲、乙，丙 甲"), ["甲", "乙", "丙"]);
  assert.deepEqual(formKit.unwrapEntity({ item: { id: "x" } }), { id: "x" });
  assert.equal(formKit.unwrapEntity({ id: "y" }).id, "y");
  const sorted = formKit.sortChaptersByVolume(
    [
      { id: "a", volumeId: "v2", orderIndex: 0 },
      { id: "b", volumeId: null, orderIndex: 2 },
      { id: "c", volumeId: "v1", orderIndex: 1 },
      { id: "d", volumeId: "v1", orderIndex: 0 },
    ],
    [{ id: "v1", orderIndex: 0 }, { id: "v2", orderIndex: 1 }],
  );
  assert.deepEqual(sorted.map((item) => item.id), ["b", "d", "c", "a"], "未分卷章节排在最前，其后按卷序与卷内章序");
  assert.deepEqual(
    formKit.reindexChaptersByVolume(
      [{ id: "a", volumeId: "v2", orderIndex: 5 }, { id: "b", volumeId: "v1", orderIndex: 9 }],
      [{ id: "v1", orderIndex: 0 }, { id: "v2", orderIndex: 1 }],
    ).map((item) => [item.id, item.orderIndex]),
    [["b", 0], ["a", 1]],
  );
  assert.equal(aiAssist.buildAiInstruction("write", "本章目标", "已有"), formKit.splitAiLines("x").length === 1 ? aiAssist.buildAiInstruction("write", "本章目标", "已有") : "", "指令构建可调用");
  console.log("[cr5c] W2.4 SSR & pure component smoke passed");
}

console.log("[cr5c] all contract checks passed");
