/**
 * 洁净室 Phase CR-5a 契约测试（test-first）：锁定前端壳、UI 原语、Diff 视图、
 * 双主题样式变量与构建/检查脚本的公开契约。
 *
 * U1 路由垫片：路径解析 / 查询参数 / 历史栈 push/replace/back / 动态段 / Link 渲染与点击拦截。
 * U2 导出与 SSR：kit、diff、layout、brand、landing 导出完整；0 处 node:* 依赖；
 *    renderToStaticMarkup 烟测 Button/Badge/InlineDiffText/InkstoneMark/DiffReview/AppShell 等。
 * U3 样式与脚本：--yf-* / 设计 token / 深浅双主题 / 窄屏规则；check.mjs 保留 LICENSE
 *    Required Notice 硬门禁；check-i18n.mjs 正常统计并拦截缺失与重复键。
 *
 * 纯 node:assert + esbuild 打包，零外网、零 DOM。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const readText = (rel) => fs.readFileSync(abs(rel), "utf8");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr5a-"));
const outFile = path.join(tmpDir, "bundle.mjs");

/* ================================================================
 * 打包（真实 React + 真实组件）
 * ================================================================ */
const entrySource = [
  `export * as nav from "./client/shims/navigation.ts";`,
  `export * as linkMod from "./client/shims/link.tsx";`,
  `export * as appMod from "./client/app.tsx";`,
  `export * as kit from "./src/yanfield/components/ui/kit.tsx";`,
  `export * as pendingIcon from "./src/yanfield/components/ui/LinkPendingIcon.tsx";`,
  `export * as shell from "./src/yanfield/components/layout/AppShell.tsx";`,
  `export * as mark from "./src/yanfield/components/brand/InkstoneMark.tsx";`,
  `export * as landing from "./src/yanfield/components/landing/constants.ts";`,
  `export * as diffIndex from "./src/yanfield/components/diff/index.ts";`,
  `export * as inlineDiff from "./src/yanfield/components/diff/InlineDiffText.tsx";`,
  `export * as blockView from "./src/yanfield/components/diff/DiffBlockView.tsx";`,
  `export * as review from "./src/yanfield/components/diff/DiffReview.tsx";`,
  `export * as React from "react";`,
  `export { renderToStaticMarkup } from "react-dom/server";`,
].join("\n");

await esbuild.build({
  stdin: { contents: entrySource, resolveDir: root, loader: "tsx", sourcefile: "cr5a-entry.tsx" },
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
  nav, linkMod, appMod, kit, pendingIcon, shell, mark, landing,
  diffIndex, blockView, inlineDiff, review, React, renderToStaticMarkup,
} = mod;

const render = (element) => renderToStaticMarkup(element);
const h = React.createElement;

/* ================================================================
 * U1. 路由垫片与 App 壳
 * ================================================================ */
{
  function Probe() {
    const pathname = nav.usePathname();
    const search = nav.useSearchParams();
    const params = nav.useParams();
    return h("div", {
      "data-path": pathname,
      "data-chapter": search.get("chapterId") ?? "",
      "data-novel": params.novelId ?? "",
      "data-id": params.id ?? "",
    });
  }

  assert.equal(nav.getPath(), "/library", "无 sessionStorage 时默认从书架开始");
  assert.equal(nav.canGoBack(), false);
  assert.equal(nav.goBack(), false, "根页面后退返回 false");
  assert.equal(render(h(Probe)), '<div data-path="/library" data-chapter="" data-novel="" data-id=""></div>');

  // navigate 归一化、push、动态段与查询参数
  nav.navigate("editor/n1?chapterId=c1");
  assert.equal(nav.getPath(), "/editor/n1?chapterId=c1", "相对路径自动补前导斜杠");
  assert.equal(nav.canGoBack(), true);
  let html = render(h(Probe));
  assert.match(html, /data-path="\/editor\/n1"/);
  assert.match(html, /data-chapter="c1"/);
  assert.match(html, /data-novel="n1"/);
  assert.match(html, /data-id="n1"/);

  // 相同路径 push 不重复入栈
  nav.navigate("/editor/n1?chapterId=c1", "push");
  assert.equal(nav.getPath(), "/editor/n1?chapterId=c1");
  assert.equal(nav.goBack(), true);
  assert.equal(nav.getPath(), "/library", "重复 push 不新增历史记录");
  assert.equal(nav.canGoBack(), false);

  // replace 替换栈顶
  nav.navigate("/settings", "replace");
  assert.equal(nav.getPath(), "/settings");
  assert.equal(nav.canGoBack(), false, "replace 不应增加历史深度");

  // 作品子路由 + URL 解码
  nav.navigate("/novel/n2/bible");
  html = render(h(Probe));
  assert.match(html, /data-path="\/novel\/n2\/bible"/);
  assert.match(html, /data-novel="n2"/);
  assert.match(html, /data-id="n2"/);

  nav.navigate(`/editor/${encodeURIComponent("易书")}?chapterId=c9`);
  html = render(h(Probe));
  assert.match(html, /data-novel="易书"/, "动态段应做 URL 解码");
  assert.match(html, /data-chapter="c9"/);

  // useRouter 语义
  let router = null;
  function RouterProbe() {
    router = nav.useRouter();
    return h("span", null, "probe");
  }
  render(h(RouterProbe));
  assert.equal(typeof router.push, "function");
  assert.equal(typeof router.replace, "function");
  assert.equal(typeof router.back, "function");
  assert.equal(typeof router.refresh, "function");
  assert.equal(router.prefetch("/settings"), undefined);
  const beforeRouter = nav.getPath();
  router.replace("/settings");
  assert.equal(nav.getPath(), "/settings");
  router.push("/library");
  assert.equal(nav.getPath(), "/library");
  router.back();
  assert.equal(nav.getPath(), "/settings");
  router.push(beforeRouter);
  assert.equal(nav.getPath(), beforeRouter);

  // redirect 使用 replace
  nav.navigate("/library", "replace");
  nav.redirect("/library?tab=recent");
  assert.equal(nav.getPath(), "/library?tab=recent");

  // 链路垫片：useLinkStatus 恒为未 pending
  assert.deepEqual(linkMod.useLinkStatus(), { pending: false });

  // Link 渲染与 href 归一化
  const Link = linkMod.default;
  assert.equal(typeof Link, "function");
  const anchor1 = Link({ href: "/library", children: "书架" });
  assert.equal(anchor1.type, "a");
  assert.equal(anchor1.props.href, "/library");
  assert.equal(anchor1.props.children, "书架");

  const anchor2 = Link({
    href: { pathname: "/editor/a", search: "chapterId=c1", hash: "#top" },
    children: "写",
  });
  assert.equal(anchor2.props.href, "/editor/a?chapterId=c1#top", "search 缺少 ? 时应补齐");
  const anchor3 = Link({ href: { search: "?x=1" }, children: "x" });
  assert.equal(anchor3.props.href, "/?x=1", "缺 pathname 回退 /");
  const anchor4 = Link({ href: { pathname: "/a", search: "?y=2" }, children: "y" });
  assert.equal(anchor4.props.href, "/a?y=2", "search 已带 ? 时不重复添加");

  // Link 点击拦截：普通左键走 SPA 导航；修饰键 / 非左键 / preventDefault 不拦截
  const makeEvent = (extra = {}) => ({
    defaultPrevented: false,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    button: 0,
    preventDefault() {
      this.defaultPrevented = true;
    },
    ...extra,
  });
  nav.navigate("/library", "replace");
  const ev1 = makeEvent();
  anchor2.props.onClick(ev1);
  assert.equal(ev1.defaultPrevented, true);
  assert.equal(nav.getPath(), "/editor/a?chapterId=c1#top");

  let navigateSeen = 0;
  let clickSeen = 0;
  const anchor5 = Link({
    href: "/settings",
    children: "s",
    onClick: () => {
      clickSeen += 1;
    },
    onNavigate: () => {
      navigateSeen += 1;
    },
  });
  const ev2 = makeEvent({ ctrlKey: true });
  anchor5.props.onClick(ev2);
  assert.equal(clickSeen, 1);
  assert.equal(navigateSeen, 1, "修饰键点击也应通知 onNavigate");
  assert.equal(ev2.defaultPrevented, false, "Ctrl+点击交给浏览器新标签页打开");
  assert.notEqual(nav.getPath(), "/settings", "修饰键不改变应用内路由");

  const anchor6 = Link({ href: "/settings", replace: true, children: "s" });
  const ev3 = makeEvent({ button: 2 });
  anchor6.props.onClick(ev3);
  assert.equal(ev3.defaultPrevented, false, "中键/右键不拦截");
  const ev4 = makeEvent();
  anchor6.props.onClick(ev4);
  assert.equal(ev4.defaultPrevented, true);
  assert.equal(nav.getPath(), "/settings");

  const anchor7 = Link({
    href: "/settings",
    children: "s",
    onClick: (event) => event.preventDefault(),
  });
  const ev5 = makeEvent();
  anchor7.props.onClick(ev5);
  assert.equal(ev5.defaultPrevented, true);
  assert.equal(nav.getPath(), "/settings");

  // App 壳入口
  assert.equal(typeof appMod.YanfieldApp, "function", "client/app.tsx 必须导出 YanfieldApp");
}

/* ================================================================
 * U2. 导出完整性 + SSR 烟测
 * ================================================================ */
{
  // 浏览器文件不得引入 node:* 模块
  const browserFiles = [
    "client/app.tsx",
    "client/shims/link.tsx",
    "client/shims/navigation.ts",
    "src/yanfield/components/ui/kit.tsx",
    "src/yanfield/components/ui/LinkPendingIcon.tsx",
    "src/yanfield/components/layout/AppShell.tsx",
    "src/yanfield/components/brand/InkstoneMark.tsx",
    "src/yanfield/components/landing/constants.ts",
    "src/yanfield/components/diff/index.ts",
    "src/yanfield/components/diff/InlineDiffText.tsx",
    "src/yanfield/components/diff/DiffBlockView.tsx",
    "src/yanfield/components/diff/DiffReview.tsx",
  ];
  for (const rel of browserFiles) {
    const source = readText(rel);
    assert.doesNotMatch(source, /from\s+["']node:|require\(\s*["']node:|import\(\s*["']node:/, `${rel} 不得引入 node:* 模块`);
  }

  // kit 导出名完整性
  const kitExports = [
    "Button", "IconButton", "Input", "Textarea", "Select", "Switch", "Slider",
    "Card", "Badge", "Kbd", "Spinner", "Skeleton", "Progress", "EmptyState",
    "Tabs", "Segmented", "Tooltip", "useMounted", "useOverlayEscape",
    "Dialog", "ConfirmDialog", "Sheet", "Dropdown", "useToast", "ToastProvider", "Markdown",
  ];
  for (const name of kitExports) {
    assert.equal(typeof kit[name], "function", `kit 必须导出 ${name}`);
  }

  // 其他组件导出
  assert.equal(typeof pendingIcon.LinkPendingIcon, "function");
  assert.equal(typeof shell.AppShell, "function");
  assert.equal(typeof shell.default, "function");
  assert.equal(shell.default, shell.AppShell, "AppShell 同时提供默认导出与具名导出");
  assert.equal(typeof mark.InkstoneMark, "function");
  assert.equal(typeof diffIndex.DiffReview, "function");
  assert.equal(typeof diffIndex.DiffBlockView, "function");
  assert.equal(typeof diffIndex.InlineDiffText, "function");
  assert.equal(typeof diffIndex.BLOCK_TYPE_LABEL, "object");
  assert.equal(typeof review.DiffReview, "function");
  assert.equal(typeof blockView.DiffBlockView, "function");
  assert.equal(typeof inlineDiff.InlineDiffText, "function");

  // landing/constants
  assert.match(landing.GITHUB_URL, /^https:\/\/github\.com\/duxiangli\//);
  assert.equal(landing.DOCS_URL, `${landing.GITHUB_URL}#readme`);
  assert.equal(landing.ISSUES_URL, `${landing.GITHUB_URL}/issues`);
  const rootPkg = JSON.parse(readText("package.json"));
  assert.equal(landing.VERSION, `v${rootPkg.version}`, "VERSION 取自根 package.json 版本");
  assert.equal(landing.NAV_LINKS.length, 4);
  for (const item of landing.NAV_LINKS) {
    assert.match(item.href, /^#/);
    assert.ok(item.label.length > 0);
  }

  // ---- Button ----
  const btn = render(h(kit.Button, { variant: "primary", size: "sm" }, "保存"));
  assert.match(btn, /^<button/);
  assert.match(btn, /type="button"/);
  assert.match(btn, /保存/);
  assert.doesNotMatch(btn, /disabled=""/);
  const btnLoading = render(h(kit.Button, { loading: true }, "提交中"));
  assert.match(btnLoading, /disabled=""/, "loading 态禁用按钮");
  assert.match(btnLoading, /animate-spin/);
  const btnDisabled = render(h(kit.Button, { disabled: true, variant: "danger" }, "删除"));
  assert.match(btnDisabled, /disabled=""/);
  const btnIcon = render(h(kit.Button, { icon: h("i", null, "★") }, "带图标"));
  assert.match(btnIcon, /★/);

  // ---- IconButton ----
  const iconBtn = render(h(kit.IconButton, { label: "设置", active: true, size: "sm" }, "X"));
  assert.match(iconBtn, /aria-label="设置"/);
  assert.match(iconBtn, /aria-pressed="true"/);
  assert.match(iconBtn, /title="设置"/);

  // ---- Badge ----
  const badge = render(h(kit.Badge, { tone: "success" }, "已同步"));
  assert.match(badge, /^<span/);
  assert.match(badge, /已同步/);
  assert.match(badge, /rounded-full/);
  assert.match(badge, /text-success/);

  // ---- Kbd / Skeleton / Progress / Card / EmptyState / Spinner ----
  assert.match(render(h(kit.Kbd, null, "Ctrl")), /<kbd[^>]*class="kbd"[^>]*>Ctrl<\/kbd>/);
  assert.match(render(h(kit.Skeleton, { className: "h-4" })), /skeleton-shimmer/);
  const progress = render(h(kit.Progress, { value: 40, max: 100 }));
  assert.match(progress, /width:40%/, "Progress 应按 value/max 计算宽度");
  assert.match(render(h(kit.Progress, { value: 999 })), /width:100%/);
  assert.match(render(h(kit.Progress, { value: -5 })), /width:0%/);
  const card = render(h(kit.Card, { hover: true }, "卡片内容"));
  assert.match(card, /^<div/);
  assert.match(card, /卡片内容/);
  assert.match(card, /rounded-lg/);
  const cardAs = render(h(kit.Card, { as: "section" }, "节"));
  assert.match(cardAs, /^<section/);
  const empty = render(h(kit.EmptyState, { icon: h("i", null, "◇"), title: "空空如也", description: "暂无内容", action: h("button", null, "新建") }));
  assert.match(empty, /空空如也/);
  assert.match(empty, /暂无内容/);
  assert.match(empty, /新建/);
  const spinner = render(h(kit.Spinner, { size: "lg" }));
  assert.match(spinner, /aria-label="加载中"/);
  assert.match(spinner, /animate-spin/);

  // ---- Tabs / Segmented ----
  const tabs = render(h(kit.Tabs, {
    tabs: [{ value: "a", label: "甲", count: 3 }, { value: "b", label: "乙" }],
    value: "a",
    onChange: () => undefined,
  }));
  assert.match(tabs, /role="tablist"/);
  assert.match(tabs, /role="tab"/);
  assert.match(tabs, /aria-selected="true"/);
  assert.match(tabs, /aria-selected="false"/);
  const seg = render(h(kit.Segmented, {
    options: [{ value: "x", label: "简" }, { value: "y", label: "繁" }],
    value: "y",
    onChange: () => undefined,
    size: "sm",
  }));
  assert.match(seg, /简/);
  assert.match(seg, /繁/);

  // ---- Tooltip ----
  const tip = render(h(kit.Tooltip, { label: "提示文案", side: "right" }, h("span", { title: "旧 title" }, "触发")));
  assert.match(tip, /role="tooltip"/);
  assert.match(tip, /提示文案/);
  assert.match(tip, /触发/);
  assert.doesNotMatch(tip, /旧 title/, "Tooltip 应移除子元素原生 title 避免双重提示");

  // ---- Switch / Slider ----
  const sw = render(h(kit.Switch, { checked: true, onChange: () => undefined, label: "开关名", hint: "说明", "aria-label": "开关" }));
  assert.match(sw, /role="switch"/);
  assert.match(sw, /aria-checked="true"/);
  assert.match(sw, /开关名/);
  assert.match(sw, /说明/);
  const sl = render(h(kit.Slider, { value: 30, min: 0, max: 60, step: 5, onChange: () => undefined, label: "透明度" }));
  assert.match(sl, /type="range"/);
  assert.match(sl, /value="30"/);
  assert.match(sl, /max="60"/);

  // ---- Input / Textarea / Select（无 label 时也能渲染原生控件）----
  const input = render(h(kit.Input, { label: "书名", hint: "必填", value: "", onChange: () => undefined, placeholder: "请输入" }));
  assert.match(input, /<input/);
  assert.match(input, /placeholder="请输入"/);
  assert.match(input, /<label/);
  assert.match(input, /书名/);
  assert.match(input, /必填/);
  const inputErr = render(h(kit.Input, { error: "不能为空", name: "title" }));
  assert.match(inputErr, /不能为空/);
  assert.match(inputErr, /id="title"/);
  const textarea = render(h(kit.Textarea, { label: "正文", rows: 4 }));
  assert.match(textarea, /<textarea/);
  assert.match(textarea, /rows="4"/);
  const select = render(h(kit.Select, {
    label: "模型",
    options: [{ value: "a", label: "甲" }, { value: "b", label: "乙", disabled: true }],
    value: "a",
    onChange: () => undefined,
  }));
  assert.match(select, /aria-haspopup="listbox"/);
  assert.match(select, /aria-expanded="false"/);
  assert.match(select, /甲/);
  assert.match(select, /chevron/i.test(select) ? /./ : /<svg/, "Select 应带下拉图标");
  const selectPh = render(h(kit.Select, { options: [], placeholder: "请选择模型" }));
  assert.match(selectPh, /请选择模型/);

  // ---- 浮层在未挂载时 SSR 不渲染（避免水合不一致）----
  assert.equal(render(h(kit.Dialog, { open: true, onClose: () => undefined, title: "标题" }, "内容")), "");
  assert.equal(render(h(kit.Sheet, { open: true, onClose: () => undefined, title: "抽屉" }, "内容")), "");
  assert.equal(render(h(kit.ConfirmDialog, { open: true, title: "确认", onConfirm: () => undefined, onClose: () => undefined })), "");

  // ---- Toast：未挂载时由内层接管；useToast 越界必须抛错 ----
  assert.equal(typeof kit.ToastProvider, "function");
  assert.match(render(h(kit.ToastProvider, null, h("span", null, "子节点"))), /子节点/);
  assert.throws(() => {
    function BadUse() {
      kit.useToast();
      return null;
    }
    render(h(BadUse));
  }, /ToastProvider/, "useToast 在 Provider 之外必须抛出可辨识错误");

  // ---- Markdown 安全渲染 ----
  const mdSource = [
    "# 一级标题",
    "",
    "正文含 **加粗**、*斜体*、`行内代码` 与 [链接](https://example.com/doc)。",
    "",
    "- 条目一",
    "- 条目二",
    "",
    "1. 第一",
    "2. 第二",
    "",
    "| 列A | 列B |",
    "| --- | --- |",
    "| 甲 | 乙 |",
    "",
    "```js",
    "const a = 1;",
    "```",
    "",
    "> 引用句",
    "",
    "---",
  ].join("\n");
  const md = render(h(kit.Markdown, { text: mdSource, className: "custom-md" }));
  assert.match(md, /class="markdown-body custom-md"/);
  assert.match(md, /<h2[^>]*>一级标题<\/h2>/);
  assert.match(md, /<strong>加粗<\/strong>/);
  assert.match(md, /<em>斜体<\/em>/);
  assert.match(md, /<code[^>]*>行内代码<\/code>/);
  assert.match(md, /<a[^>]*href="https:\/\/example\.com\/doc"[^>]*target="_blank"[^>]*rel="noreferrer noopener"/);
  assert.match(md, /<ul/);
  assert.match(md, /<ol/);
  assert.match(md, /<table/);
  assert.match(md, /<th[^>]*>列A<\/th>/);
  assert.match(md, /<td[^>]*>乙<\/td>/);
  assert.match(md, /<pre[^>]*><code>const a = 1;<\/code><\/pre>/);
  assert.match(md, /<blockquote/);
  assert.match(md, /<hr/);
  const mdXss = render(h(kit.Markdown, { text: "<script>alert(1)</script> <img src=x onerror=alert(2)>" }));
  assert.doesNotMatch(mdXss, /<script>/);
  assert.doesNotMatch(mdXss, /<img/);
  assert.match(mdXss, /&lt;script&gt;/, "原始 HTML 只能作为文本转义显示");

  // ---- InlineDiffText ----
  const inline = render(h(inlineDiff.InlineDiffText, {
    parts: [
      { type: "same", text: "春天" },
      { type: "add", text: "来了" },
      { type: "del", text: "走了" },
    ],
  }));
  assert.match(inline, /春天/);
  assert.match(inline, /<ins class="diff-add[^"]*"[^>]*>来了<\/ins>/);
  assert.match(inline, /<del class="diff-del[^"]*"[^>]*>走了<\/del>/);
  const inlineEmpty = render(h(inlineDiff.InlineDiffText, { parts: [] }));
  assert.match(inlineEmpty, /（无内容）/);

  // ---- DiffBlockView ----
  assert.deepEqual(diffIndex.BLOCK_TYPE_LABEL, { added: "新增", removed: "删除", changed: "修改" });
  const noop = () => undefined;
  const blockAdded = render(h(blockView.DiffBlockView, {
    item: { id: "a", type: "added", afterText: "新增段落", anchorId: null },
    index: 0,
    checked: true,
    onToggle: noop,
  }));
  assert.match(blockAdded, /role="checkbox"/);
  assert.match(blockAdded, /aria-checked="true"/);
  assert.match(blockAdded, /aria-label="接受第 1 块改动"/);
  assert.match(blockAdded, /第 1 块/);
  assert.match(blockAdded, /新增/);
  assert.match(blockAdded, /diff-add/);
  assert.match(blockAdded, /新增段落/);

  const blockReadOnly = render(h(blockView.DiffBlockView, {
    item: { id: "b", type: "removed", beforeText: "被删段落", anchorId: null },
    index: 1,
    checked: true,
    onToggle: noop,
    readOnly: true,
  }));
  assert.doesNotMatch(blockReadOnly, /role="checkbox"/, "readOnly 模式隐藏勾选框");
  assert.match(blockReadOnly, /删除/);
  assert.match(blockReadOnly, /diff-del/);
  assert.match(blockReadOnly, /被删段落/);

  const blockChanged = render(h(blockView.DiffBlockView, {
    item: { id: "c", type: "changed", beforeText: "旧", afterText: "新", anchorId: null },
    index: 2,
    checked: false,
    onToggle: noop,
  }));
  assert.match(blockChanged, /aria-checked="false"/);
  assert.match(blockChanged, /aria-label="接受第 3 块改动"/);
  assert.match(blockChanged, /修改/);
  assert.match(blockChanged, /diff-del/);
  assert.match(blockChanged, /diff-add/);

  const blockInline = render(h(blockView.DiffBlockView, {
    item: { id: "d", type: "changed", beforeText: "旧", afterText: "新", inline: [{ type: "del", text: "旧" }, { type: "add", text: "新" }], anchorId: null },
    index: 0,
    checked: true,
    onToggle: noop,
  }));
  assert.match(blockInline, /<del class="diff-del/);
  assert.match(blockInline, /<ins class="diff-add/);

  const blockEmpty = render(h(blockView.DiffBlockView, {
    item: { id: "e", type: "added", anchorId: null },
    index: 0,
    checked: true,
    onToggle: noop,
  }));
  assert.match(blockEmpty, /（空段落）/);

  // ---- DiffReview ----
  assert.equal(render(h(review.DiffReview, { open: false, beforeHtml: "<p>甲</p>", afterHtml: "<p>乙</p>" })), "", "弹窗关闭时不渲染");
  assert.equal(render(h(review.DiffReview, { open: true, beforeHtml: "<p>甲</p>", afterHtml: "<p>乙</p>" })), "", "弹窗依赖客户端挂载，SSR 不渲染");
  const inlineReview = render(h(review.DiffReview, {
    open: true,
    mode: "inline",
    beforeHtml: "<p>旧文案内容</p>",
    afterHtml: "<p>新文案内容</p>",
  }));
  assert.match(inlineReview, /改动预览/);
  assert.match(inlineReview, /共 1 块改动/);
  assert.match(inlineReview, /修改 1 处/);
  assert.match(inlineReview, /第 1 块/);
  assert.match(inlineReview, /diff-del/);
  assert.match(inlineReview, /diff-add/);
  const inlineSame = render(h(review.DiffReview, {
    open: true,
    mode: "inline",
    beforeHtml: "<p>完全一致</p>",
    afterHtml: "<p>完全一致</p>",
    title: "自定义标题",
    description: "说明文字",
  }));
  assert.match(inlineSame, /自定义标题/);
  assert.match(inlineSame, /说明文字/);
  assert.match(inlineSame, /共 0 块改动/);
  assert.match(inlineSame, /没有可审阅的改动/);

  // ---- LinkPendingIcon ----
  const pending = render(h(pendingIcon.LinkPendingIcon, { className: "icon-x" }, h("span", null, "箭头")));
  assert.match(pending, /箭头/, "非 pending 状态直接渲染 children");

  // ---- InkstoneMark ----
  const brand = render(h(mark.InkstoneMark, { className: "size-9" }));
  assert.match(brand, /role="img"/);
  assert.match(brand, /aria-label="易书"/);
  assert.match(brand, /data:image\//, "品牌标识以内联 data URI 渲染");
  assert.match(brand, /dark:hidden/);
  assert.match(brand, /dark:block/);

  // ---- AppShell ----
  nav.navigate("/library", "replace");
  const shellLib = render(h(shell.AppShell, { active: "library" }, h("div", null, "页面内容")));
  assert.match(shellLib, /aria-label="主导航"/);
  assert.match(shellLib, /aria-label="易书首页"/);
  assert.match(shellLib, /yf-library-drag/);
  assert.match(shellLib, /aria-label="更多"/, "窄屏顶栏必须保留 ⋯ 更多菜单入口");
  assert.match(shellLib, /页面内容/);
  assert.match(shellLib, /aria-label="书架"/);
  assert.match(shellLib, /aria-label="设置"/);
  assert.match(shellLib, /aria-label="闪念收件箱"/);

  nav.navigate("/editor/n7?chapterId=c1", "replace");
  const shellEditor = render(h(shell.AppShell, { novelId: "n7", active: "editor" }, h("div", null, "编辑区")));
  assert.match(shellEditor, /yf-desktop-titlebar/);
  assert.match(shellEditor, /yf-desktop-titlebar-row/);
  assert.match(shellEditor, /继续写作/);
  assert.match(shellEditor, /href="\/editor\/n7"/);
  assert.doesNotMatch(shellEditor, /yf-library-drag/, "非书架页不渲染书架拖拽条");
  assert.match(shellEditor, /编辑区/);
  const shellFlush = render(h(shell.AppShell, { novelId: "n7", active: "editor", flush: true }, h("div", null, "全高")));
  assert.match(shellFlush, /h-dvh/);
  assert.match(shellFlush, /overflow-hidden/);
}

/* ================================================================
 * U3. 样式变量与脚本契约
 * ================================================================ */
{
  const globals = readText("src/yanfield/app/globals.css");
  const appCss = readText("client/app.css");

  // 设计 token（浅色）
  const lightTokens = [
    "--paper", "--paper-deep", "--surface", "--surface-2", "--surface-3",
    "--ink", "--ink-2", "--ink-3", "--ink-4", "--line", "--line-strong",
    "--accent", "--accent-hover", "--accent-soft", "--accent-ink",
    "--jade", "--jade-soft", "--gold", "--gold-soft", "--danger", "--success", "--warning",
    "--shadow-sm", "--shadow-md", "--shadow-lg", "--shadow-paper",
    "--radius", "--font-ui", "--font-serif", "--font-mono",
  ];
  for (const token of lightTokens) {
    assert.ok(globals.includes(`${token}:`), `globals.css 缺少设计 token ${token}`);
  }
  // 深色主题覆盖（双主题）
  assert.match(globals, /\[data-theme="dark"\]/, "必须存在深色主题作用域");
  const darkBlock = globals.slice(globals.indexOf('[data-theme="dark"]'));
  for (const token of ["--paper", "--ink", "--accent", "--surface", "--line", "--danger", "--success"]) {
    assert.ok(darkBlock.includes(`${token}:`), `深色主题必须重定义 ${token}`);
  }
  assert.match(globals, /@theme inline/, "globals.css 必须保留 Tailwind @theme 映射");
  assert.match(globals, /@custom-variant dark/, "globals.css 必须保留 dark 变体定义");

  // 编辑器与 diff 关键类
  for (const cls of [".prose-paper", ".diff-add", ".diff-del", ".ai-suggest", ".yf-menu-motion", ".yf-overlay-motion", ".yf-dialog-motion", ".yf-drawer-motion", ".yf-window-motion", ".yf-backdrop-motion", "@starting-style", ".scroll-thin", ".kbd", ".skeleton-shimmer"]) {
    assert.ok(globals.includes(cls), `globals.css 缺少关键类 ${cls}`);
  }
  for (const marker of ["--yf-overlay-transition", "--yf-open-duration", "--yf-offset", "--yf-ui-scale", "--yf-text-cursor", 'data-motion="off"', "@media (prefers-reduced-motion: reduce)", ".yf-find-match", ".yf-find-active", ".yf-inactive-selection", ".yf-reference-document", ".card-document"]) {
    assert.ok(globals.includes(marker), `globals.css 缺少关键契约 ${marker}`);
  }

  // 客户端壳样式
  assert.match(appCss, /@import "tailwindcss"/);
  assert.match(appCss, /@import "\.\.\/src\/yanfield\/app\/globals\.css"/);
  for (const marker of [
    ":host", ".yf-app", ".yf-content", ".yf-portal", ".yf-editor-header",
    ".yf-library-drag", ".yf-library-body", ".yf-editor-page", ".yf-scroll-x",
    'html[data-desktop-titlebar="overlay"]', "env(titlebar-area-width", "yf-desktop-titlebar-row",
    "@media (max-width: 639px)", "-webkit-app-region: drag", "-webkit-app-region: no-drag",
  ]) {
    assert.ok(appCss.includes(marker), `client/app.css 缺少关键契约 ${marker}`);
  }
  // 不得套用第二层 .yf-app 包裹正文
  assert.match(appCss, /\.yf-content\s*\{/, "必须保留 .yf-content 滚动容器");

  // 子包清单：版本保留、private、改名 yishu-core
  const yanfieldPkg = JSON.parse(readText("src/yanfield/package.json"));
  assert.equal(yanfieldPkg.version, "0.1.1", "子包版本号不得改变（/api/system 读取）");
  assert.equal(yanfieldPkg.private, true);
  assert.equal(typeof yanfieldPkg.name, "string");
  assert.ok(yanfieldPkg.name.length > 0);
  assert.match(readText("src/yanfield/app/api/system/route.ts"), /import\s*\{\s*version(?:\s+as\s+appVersion)?\s*\}\s*from\s*"@\/package\.json"/, "/api/system 仍从 @/package.json 读取 version");

  // icon.svg：本仓原创 Yishu 图标，不得含旧品牌
  const icon = readText("icon.svg");
  assert.match(icon, /<svg[\s>]/);
  assert.ok(icon.includes("易书 Yishu"), "icon.svg 应为易书 Yishu 原创图标");
  assert.doesNotMatch(icon, /Yanfield|砚田/);

  // check.mjs：独立商业版 LICENSE 版权硬门禁
  const checkSrc = readText("scripts/check.mjs");
  assert.ok(checkSrc.includes('path.join(root, "LICENSE")'), "check.mjs 必须读取 LICENSE");
  assert.ok(checkSrc.includes("Copyright (c) 2026 duxiangli"), "check.mjs 必须校验 duxiangli 版权声明");
  assert.ok(checkSrc.includes("All Rights Reserved"), "check.mjs 必须校验 All Rights Reserved");
  assert.equal(/ZzimaR/.test(checkSrc), false, "check.mjs 不得残留旧上游品牌");
  assert.match(checkSrc, /process\.exit\(1\)/, "校验失败必须非零退出");
  assert.ok(checkSrc.includes("package.json"), "check.mjs 必须校验根 package.json");
  assert.ok(checkSrc.includes("i18n/en"), "check.mjs 必须校验英文词典重复键");

  // build.mjs：路由生成 + Tailwind 样式 + 状态栏样式追加
  const buildSrc = readText("scripts/build.mjs");
  assert.ok(buildSrc.includes("routes.js"));
  assert.ok(buildSrc.includes("@tailwindcss/cli"));
  assert.ok(buildSrc.includes("styles.generated.css"));
  assert.ok(buildSrc.includes("EditorStatusBar.module.css"));

  // agent-live.mjs：保留本地实例校验与套件参数
  const liveSrc = readText("scripts/agent-live.mjs");
  assert.ok(liveSrc.includes("scripts/agent-live.mjs"));
  assert.ok(liveSrc.includes("127.0.0.1"));
  assert.ok(liveSrc.includes("localhost"));
  assert.ok(liveSrc.includes("/yanfield/api"));
  assert.ok(liveSrc.includes("chapterBatchRouting"));

  // check-i18n.mjs：真实运行当前仓库必须 0 missing / 0 duplicates
  const currentRun = spawnSync(process.execPath, [abs("scripts/check-i18n.mjs"), "--json"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(currentRun.status, 0, `check-i18n 当前仓库应通过：${currentRun.stderr}`);
  const report = JSON.parse(currentRun.stdout);
  assert.ok(report.dictKeys > 4000, `词典键数量异常：${report.dictKeys}`);
  assert.equal(report.missing.length, 0);
  assert.equal(report.duplicates.length, 0);
  assert.ok(report.usedKeys > 3000);

  // check-i18n.mjs：临时夹具上必须拦截缺失键与重复键并退出 1
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-i18n-fixture-"));
  const dictDir = path.join(fixture, "src/yanfield/lib/i18n/en");
  const componentsDir = path.join(fixture, "src/yanfield/components");
  fs.mkdirSync(dictDir, { recursive: true });
  fs.mkdirSync(componentsDir, { recursive: true });
  for (const rel of ["src/yanfield/app", "client", "src/yanfield/lib"]) {
    fs.mkdirSync(path.join(fixture, rel), { recursive: true });
  }
  fs.writeFileSync(
    path.join(dictDir, "sample.ts"),
    ['export const sample = {', '  "已知键": "Known",', '  "重复键": "First",', '  "重复键": "Second",', "};", ""].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(componentsDir, "Probe.tsx"),
    ['export function Probe() {', '  return <span>{t("已知键")}{t("缺失键")}</span>;', "}", ""].join("\n"),
    "utf8",
  );
  const badRun = spawnSync(process.execPath, [abs("scripts/check-i18n.mjs")], {
    cwd: fixture,
    encoding: "utf8",
  });
  assert.equal(badRun.status, 1, "存在缺失/重复键时 check-i18n 必须非零退出");
  assert.match(badRun.stdout, /MISSING "缺失键"/);
  assert.match(badRun.stdout, /missing: 1/);
  assert.match(badRun.stderr, /duplicate dictionary keys: 1/);
  assert.match(badRun.stderr, /DUPLICATE sample\.ts: 重复键/);

  const jsonBad = spawnSync(process.execPath, [abs("scripts/check-i18n.mjs"), "--json"], {
    cwd: fixture,
    encoding: "utf8",
  });
  assert.equal(jsonBad.status, 1);
  const badReport = JSON.parse(jsonBad.stdout);
  assert.equal(badReport.missing[0].key, "缺失键");
  assert.equal(badReport.duplicates.length, 1);
  assert.ok(badReport.unusedByFile["sample.ts"].includes("重复键"));
}

console.log("[cr5a] ALL CONTRACTS PASSED (U1 routing/link/app, U2 exports+SSR, U3 styles+scripts)");
