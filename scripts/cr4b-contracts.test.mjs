/**
 * 洁净室 Phase CR-4b 契约测试（test-first）：锁定 lib/i18n 核心与 11 个上游英文词典。
 *
 * H1 core.ts：normalizeLocale、installLocaleBridge 安装/通知/卸载幂等、
 *    subscribeLocale 退订与监听器抛错隔离、t / translateFor（中英、回退、插值、
 *    单复数、两条复合规则）、hasTranslation、localized。
 * H2 词典：11 个英词典条目非空 string 或 {one, other}、无文件内重复键、
 *    占位符与中文键集合完全一致；重写完成后长英文句子（>=30 字符）相对基线
 *    082a52c7 的原样复用率必须 < 15%。
 * H3 index.tsx：导出完整、core 不引入 React、SSR 可渲染、0 处 node:* 导入。
 *
 * 纯 node:assert + esbuild 打包，零外网、零 DOM。
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr4b-"));
const outFile = path.join(tmpDir, "bundle.mjs");

const BASELINE = "082a52c77f3d04d55155511672794895077ad4d3";

const dictNames = [
  "ai", "archives", "cards", "common", "editor", "landing",
  "library", "outline", "presets", "server", "settings",
];
const dictRel = (name) => `src/yanfield/lib/i18n/en/${name}.ts`;

/* ------------------------------ 打包 ------------------------------ */

const entrySource = [
  `export * as core from "./src/yanfield/lib/i18n/core.ts";`,
  `export * as indexMod from "./src/yanfield/lib/i18n/index.tsx";`,
  `export * as enMod from "./src/yanfield/lib/i18n/en.ts";`,
  ...dictNames.map((name, index) => `export * as d${index} from ${JSON.stringify("./" + dictRel(name))};`),
  `export * as React from "react";`,
  `export { renderToString } from "react-dom/server";`,
].join("\n");

await esbuild.build({
  stdin: { contents: entrySource, resolveDir: root, loader: "tsx", sourcefile: "cr4b-entry.tsx" },
  outfile: outFile,
  bundle: true,
  platform: "node",
  format: "esm",
  jsx: "automatic",
  target: "node22",
  external: ["node:sqlite"],
  alias: {
    "@": abs("src/yanfield"),
    "next/server": abs("src/shims/next-server.ts"),
  },
  plugins: [{
    name: "root-package-json",
    setup(build) {
      build.onResolve({ filter: /^@\/package\.json$/ }, () => ({ path: abs("package.json") }));
    },
  }],
  banner: {
    js: "import { createRequire as __yfCreateRequire } from \"node:module\"; const require = __yfCreateRequire(import.meta.url);",
  },
  logLevel: "silent",
});

const mod = await import(pathToFileURL(outFile).href);
const { core, indexMod, enMod, React, renderToString } = mod;
const { en } = enMod;

const isPlainString = (value) => typeof value === "string" && value.length > 0;
const isPlural = (value) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  isPlainString(value.one) &&
  isPlainString(value.other) &&
  Object.keys(value).length === 2;

/* ================================================================
 * H1. core.ts
 * ================================================================ */
{
  const {
    normalizeLocale, installLocaleBridge, getYanfieldLocale, subscribeLocale,
    t, translateFor, hasTranslation, localized,
  } = core;

  /* ---- normalizeLocale ---- */
  assert.equal(normalizeLocale("en"), "en");
  assert.equal(normalizeLocale("en-US"), "en");
  assert.equal(normalizeLocale("EN-gb"), "en");
  assert.equal(normalizeLocale("zh"), "zh");
  assert.equal(normalizeLocale("zh-CN"), "zh");
  assert.equal(normalizeLocale("fr"), "zh");
  assert.equal(normalizeLocale(""), "zh");
  assert.equal(normalizeLocale(undefined), "zh");

  /* ---- 初始状态：中文环境 ---- */
  assert.equal(getYanfieldLocale(), "zh");
  const sampleKey = Object.keys(en).find((key) => typeof en[key] === "string" && !/\{/.test(key));
  const sampleValue = en[sampleKey];
  assert.ok(sampleKey && typeof sampleValue === "string");
  assert.equal(t(sampleKey), sampleKey, "中文环境返回键本身");
  assert.equal(translateFor("zh", sampleKey), sampleKey);
  assert.equal(translateFor("en", sampleKey), en[sampleKey]);
  assert.equal(t("绝不存在的键_CR4B"), "绝不存在的键_CR4B", "缺词条回退中文键");

  /* ---- hasTranslation ---- */
  assert.equal(hasTranslation(sampleKey), true);
  assert.equal(hasTranslation("绝不存在的键_CR4B"), false);
  assert.equal(hasTranslation("toString"), false, "只认自身词条，不误判原型属性");

  /* ---- 插值 ---- */
  assert.equal(
    translateFor("zh", "你好 {name}！", { name: "易书" }),
    "你好 易书！",
    "中文回退键也会做插值",
  );
  assert.equal(
    translateFor("en", "Missing {a} and {b}", { a: "A", b: "B" }),
    "Missing A and B",
  );
  assert.equal(
    translateFor("en", "Keep {a} raw", { a: undefined }),
    "Keep {a} raw",
    "undefined 保留占位符",
  );
  assert.equal(
    translateFor("en", "Keep {a} raw", { a: null }),
    "Keep {a} raw",
    "null 保留占位符",
  );
  assert.equal(
    translateFor("en", "Count {n}", { n: 0 }),
    "Count 0",
    "0 视作有效参数",
  );
  assert.equal(translateFor("zh", "无参数 {a}"), "无参数 {a}");

  /* ---- 单复数：取词典中首个复数条目动态校验 ---- */
  const pluralKey = Object.keys(en).find((key) => isPlural(en[key]) && /\{\w+\}/.test(key) && /^\{\w+\}$/.test(key.split(/\s/)[0] ?? ""));
  const fallbackPluralKey = Object.keys(en).find((key) => isPlural(en[key]));
  const chosenPluralKey = pluralKey ?? fallbackPluralKey;
  assert.ok(chosenPluralKey, "词典必须存在单复数条目");
  const forms = en[chosenPluralKey];
  const placeholder = /\{(\w+)\}/.exec(chosenPluralKey)?.[1] ?? "count";
  const oneText = translateFor("en", chosenPluralKey, { [placeholder]: 1, count: 1 });
  const otherText = translateFor("en", chosenPluralKey, { [placeholder]: 2, count: 2 });
  const expectedOne = forms.one.replace(/\{(\w+)\}/g, (whole, name) => {
    const params = { [placeholder]: 1, count: 1 };
    return params[name] === undefined ? whole : String(params[name]);
  });
  const expectedOther = forms.other.replace(/\{(\w+)\}/g, (whole, name) => {
    const params = { [placeholder]: 2, count: 2 };
    return params[name] === undefined ? whole : String(params[name]);
  });
  assert.equal(oneText, expectedOne, "count=1 取 one");
  assert.equal(otherText, expectedOther, "count=2 取 other");
  // 复数判定也接受 params.n
  const nKey = Object.keys(en).find((key) => isPlural(en[key]) && !key.includes("{n}") && !key.includes("{count}"));
  if (nKey) {
    const raw = en[nKey];
    const withN = translateFor("en", nKey, { n: 1 });
    assert.equal(withN, raw.one.replace(/\{(\w+)\}/g, (w, name) => (name === "n" ? "1" : w)));
  }

  /* ---- 复合规则（只在英文生效） ---- */
  const plainKey = Object.keys(en).find(
    (key) => typeof en[key] === "string" && !/\{/.test(key) && !hasTranslation(`${key}不能为空`),
  );
  assert.ok(plainKey, "需要找一个不含占位符且未定义复合键的词条");
  assert.equal(
    translateFor("en", `${plainKey}不能为空`),
    `${en[plainKey]} is required`,
    "「X不能为空」合成英文",
  );
  assert.equal(translateFor("zh", `${plainKey}不能为空`), `${plainKey}不能为空`, "中文不套用英文复合规则");

  const suffixKey = Object.keys(en).find(
    (key) =>
      typeof en[key] === "string" &&
      !/\{/.test(key) &&
      !hasTranslation(`字段 zz_probe ${key}`),
  );
  assert.ok(suffixKey);
  assert.equal(
    translateFor("en", `字段 zz_probe ${suffixKey}`),
    `Field zz_probe ${en[suffixKey]}`,
    "「字段 X Y」合成英文",
  );
  assert.equal(translateFor("zh", `字段 zz_probe ${suffixKey}`), `字段 zz_probe ${suffixKey}`);

  /* ---- localized ---- */
  assert.equal(localized({ zh: "甲", en: "A" }), "甲");

  /* ---- installLocaleBridge / subscribeLocale ---- */
  const bridgeCalls = { subscribed: [], unsubscribed: [] };
  const makeBridge = (locale) => {
    const listeners = new Set();
    return {
      getLocale: () => locale,
      subscribe(listener) {
        listeners.add(listener);
        bridgeCalls.subscribed.push(listener);
        return () => {
          listeners.delete(listener);
          bridgeCalls.unsubscribed.push(listener);
        };
      },
      push() {
        for (const listener of [...listeners]) listener();
      },
      size: () => listeners.size,
    };
  };

  const events = [];
  const badListener = () => {
    events.push("bad");
    throw new Error("listener-boom");
  };
  const goodListener = () => events.push("good");

  const offBad = subscribeLocale(badListener);
  const offGood = subscribeLocale(goodListener);

  const bridgeA = makeBridge("en");
  const disposeA = installLocaleBridge(bridgeA);
  assert.equal(getYanfieldLocale(), "en");
  assert.deepEqual(events, ["bad", "good"], "通知时单个监听器抛错不影响后续监听器");

  // t() 使用桥接语言
  assert.equal(t(sampleKey), en[sampleKey]);
  assert.equal(localized({ zh: "甲", en: "A" }), "A");

  // 安装后再订阅：同时挂到 bridge.subscribe
  const lateListener = () => events.push("late");
  const offLate = subscribeLocale(lateListener);
  assert.equal(bridgeA.size(), 1, "订阅会同时注册到桥接源");
  bridgeA.push();
  assert.ok(events.includes("late"), "桥接事件推送会触达订阅监听器");
  offLate();
  assert.equal(bridgeA.size(), 0, "退订会释放桥接订阅");
  assert.equal(bridgeCalls.unsubscribed.length >= 1, true);

  // 旧监听器退订后不再通知
  events.length = 0;
  offBad();
  const bridgeB = makeBridge("zh");
  const disposeB = installLocaleBridge(bridgeB);
  assert.deepEqual(events, ["good"], "退订的监听器不再接收通知");
  assert.equal(getYanfieldLocale(), "zh");

  // 旧桥的 disposer 不得卸载新桥
  disposeA();
  assert.equal(getYanfieldLocale(), "zh", "旧 disposer 对已替换的桥无效果");
  assert.deepEqual(events, ["good"], "旧 disposer 不触发多余通知");

  // 当前桥 disposer 恢复默认中文，并通知监听器
  events.length = 0;
  disposeB();
  assert.equal(getYanfieldLocale(), "zh");
  assert.deepEqual(events, ["good"]);
  // 重复卸载幂等
  disposeB();
  assert.deepEqual(events, ["good"], "重复卸载保持幂等");
  offGood();
  events.length = 0;
  const disposeC = installLocaleBridge(makeBridge("en"));
  assert.deepEqual(events, [], "全部退订后不再通知");
  disposeC();
  assert.equal(getYanfieldLocale(), "zh");

  /* ---- 核心不得依赖 React / node:* ---- */
  const coreSource = fs.readFileSync(abs("src/yanfield/lib/i18n/core.ts"), "utf8");
  assert.ok(!/from\s+["']react["']/.test(coreSource), "core.ts 严禁导入 React（服务端安全）");
  assert.ok(!/["']node:/.test(coreSource), "core.ts 不得引入 node:*");

  console.log("[cr4b] H1 core passed (locale/bridge/subscribe/t/translateFor/composite/plural)");
}

/* ================================================================
 * H2. 词典结构与占位符
 * ================================================================ */
{
  const placeholderSet = (text) => new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]));
  const sameSet = (left, right) =>
    left.size === right.size && [...left].every((item) => right.has(item));

  const entryLine = /^\s*"((?:[^"\\]|\\.)*)"\s*:\s*(.+?),?\s*$/;

  for (let index = 0; index < dictNames.length; index += 1) {
    const name = dictNames[index];
    const dict = mod[`d${index}`][name];
    assert.ok(dict && typeof dict === "object", `${name} 必须导出词典对象`);
    const keys = Object.keys(dict);
    if (name !== "landing") assert.ok(keys.length > 0, `${name} 词典不得为空`);

    // 源文件按行解析，确保每条独占一行且无重复键
    const source = fs.readFileSync(abs(dictRel(name)), "utf8");
    const seen = new Set();
    let lineCount = 0;
    for (const line of source.split("\n")) {
      const match = entryLine.exec(line);
      if (!match) continue;
      lineCount += 1;
      const rawKey = match[1];
      assert.equal(seen.has(rawKey), false, `${name} 存在重复键：${rawKey}`);
      seen.add(rawKey);
    }
    assert.equal(lineCount, keys.length, `${name} 每条词条必须独占一行且可被 check-i18n 扫描`);

    for (const key of keys) {
      const value = dict[key];
      assert.ok(isPlainString(value) || isPlural(value), `${name} 词条值非法：${JSON.stringify(key)}`);
      const keyPh = placeholderSet(key);
      if (value.one !== undefined) {
        assert.ok(sameSet(keyPh, placeholderSet(value.one)), `${name} 占位符不一致(one)：${key}`);
        assert.ok(sameSet(keyPh, placeholderSet(value.other)), `${name} 占位符不一致(other)：${key}`);
      } else {
        assert.ok(sameSet(keyPh, placeholderSet(value)), `${name} 占位符不一致：${key}`);
      }
    }
  }

  // 合并词典必须包含所有分片
  const mergedKeys = new Set(Object.keys(en));
  for (let index = 0; index < dictNames.length; index += 1) {
    const name = dictNames[index];
    for (const key of Object.keys(mod[`d${index}`][name])) {
      assert.ok(mergedKeys.has(key), `en.ts 聚合缺少 ${name} 的键：${key}`);
    }
  }

  /* ---- 重写后校验：长句（>= 30 字符）相对基线原样复用率 < 15% ---- */
  const LONG_CHARS = 30;
  const parseSourceValues = (text) => {
    const values = [];
    for (const line of text.split("\n")) {
      const match = entryLine.exec(line);
      if (!match) continue;
      const rawValue = match[2].trim();
      if (rawValue.startsWith('"')) {
        try {
          values.push(JSON.parse(rawValue));
        } catch {
          /* 非法行由词典加载阶段另行暴露 */
        }
      } else if (rawValue.startsWith("{")) {
        for (const part of rawValue.matchAll(/(?:one|other)\s*:\s*("(?:[^"\\]|\\.)*")/g)) {
          try {
            values.push(JSON.parse(part[1]));
          } catch {
            /* ignore */
          }
        }
      }
    }
    return values;
  };

  const currentLong = [];
  const baselineLong = new Set();
  let baselineAvailable = true;
  for (const name of dictNames) {
    const rel = dictRel(name);
    currentLong.push(...parseSourceValues(fs.readFileSync(abs(rel), "utf8")).filter((value) => value.length >= LONG_CHARS));
    try {
      const baseText = execFileSync("git", ["show", `${BASELINE}:${rel}`], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      }).replace(/\r\n/g, "\n");
      for (const value of parseSourceValues(baseText)) {
        if (value.length >= LONG_CHARS) baselineLong.add(value);
      }
    } catch {
      baselineAvailable = false;
    }
  }
  assert.ok(currentLong.length > 500, `长英文句子数量异常少：${currentLong.length}`);

  const coreSource = fs.readFileSync(abs("src/yanfield/lib/i18n/core.ts"), "utf8");
  const legacyCore = coreSource.includes("The DSH client locale service");
  if (!baselineAvailable) {
    console.log("[cr4b] H2 baseline unavailable; skipped reuse-rate assertion");
  } else if (legacyCore) {
    // 旧实现上先跑绿：此断言仅在重写完成后生效
    console.log("[cr4b] H2 legacy implementation detected; reuse-rate gate enforced after rewrite");
  } else {
    const reused = currentLong.filter((value) => baselineLong.has(value)).length;
    const reuseRate = reused / currentLong.length;
    console.log(`[cr4b] H2 long-sentence reuse: ${reused}/${currentLong.length} = ${(reuseRate * 100).toFixed(2)}%`);
    assert.ok(
      reuseRate < 0.15,
      `长英文句子相对基线原样复用率必须 < 15%，实际 ${(reuseRate * 100).toFixed(2)}%`,
    );
  }

  console.log("[cr4b] H2 dictionaries passed (entries/placeholders/merge-order)");
}

/* ================================================================
 * H3. index.tsx 与浏览器边界
 * ================================================================ */
{
  const h = React.createElement;
  assert.equal(typeof indexMod.useLocale, "function");
  assert.equal(typeof indexMod.useT, "function");
  assert.equal(typeof indexMod.useLocalized, "function");
  for (const symbol of [
    "t", "translateFor", "normalizeLocale", "installLocaleBridge",
    "getYanfieldLocale", "subscribeLocale", "hasTranslation", "localized",
  ]) {
    assert.equal(typeof indexMod[symbol], "function", `index 应 re-export core.${symbol}`);
  }

  function Probe() {
    const locale = indexMod.useLocale();
    const tr = indexMod.useT();
    const sampleKey = Object.keys(en).find((key) => typeof en[key] === "string" && !/\{/.test(key));
    const value = indexMod.useLocalized({ zh: "甲", en: "A" });
    return h("span", null, `${locale}|${tr(sampleKey)}|${value}`);
  }
  const html = renderToString(h(Probe));
  assert.equal(html, "<span>zh|保存|甲</span>", `SSR 首帧应使用中文默认值，实际 ${html}`);

  for (const rel of [
    "src/yanfield/lib/i18n/index.tsx",
    "src/yanfield/lib/i18n/en.ts",
    ...dictNames.map(dictRel),
  ]) {
    const source = fs.readFileSync(abs(rel), "utf8");
    assert.ok(!/["']node:/.test(source), `${rel} 不得引入 node:*`);
  }

  console.log("[cr4b] H3 index SSR & browser boundary passed");
}

console.log("[cr4b] ALL GROUPS PASSED (H1/H2/H3)");
