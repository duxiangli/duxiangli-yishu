/**
 * 阶段 4b-3 静态回归：审阅国际化缺口（P1-22）与翻译检查防漏。
 *
 * 覆盖：
 *  - check-i18n.mjs 的 TypeScript AST 识别（t / tr / useT 绑定 / 导入别名 / 单双引号 /
 *    跨行调用 / 无插值模板 / 作用域遮蔽 / 普通同名函数 / 缺失与重复键 / 行号去重）；
 *  - 21 条英文词条在生产 translateFor 内核中的英文与中文结果；
 *  - 作者正文不参与翻译扫描；
 *  - 实际项目词典数量、已用键数量、缺失、重复及 AgentReview 绑定与测试登记。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const checkI18n = abs("scripts/check-i18n.mjs");

const ENTRY_TRANSLATIONS = new Map([
  ["正在提交，暂时无法批改", "You can’t mark up text while changes are being submitted."],
  ["手动批改与删段", "Manual edits and paragraph deletions"],
  ["未完成的手动编辑", "Unfinished manual edits"],
  ["未完成的 AI 原地微调", "Unfinished edits to AI suggestions"],
  ["AI 修订选择", "Decisions on AI suggestions"],
  ["本章已提交；其他章节的未提交编辑已保留，请继续处理。", "Chapter submitted. Your edits to other chapters are still available for review."],
  ["本章已处理；其他章节的未提交编辑已保留，请继续处理。", "Review complete for this chapter. Your edits to other chapters are still available for review."],
  ["编辑内容已变化，原确认已失效，请重新确认。", "Your edits have changed. Please confirm again."],
  ["其他章节仍有未提交的编辑。还原当前章节会放弃本章全部修订并恢复原文。", "Other chapters have unsubmitted edits. Reverting this chapter will discard all its revisions and restore the original text."],
  ["其他章节仍有未提交的编辑。提交当前章节只会写入本章已确认的修订。", "Other chapters have unsubmitted edits. Only confirmed revisions in this chapter will be saved."],
  ["返回处理", "Go back"],
  ["仅还原当前章节并保留其他章节编辑", "Revert this chapter and keep other edits"],
  ["仅提交本章并保留其他章节编辑", "Submit this chapter and keep other edits"],
  ["放弃其他章节编辑并还原当前章节", "Discard other edits and revert this chapter"],
  ["放弃其他章节编辑并提交本章", "Discard other edits and submit this chapter"],
  ["返回处理：不做任何提交，所有章节的编辑保持不变。", "Go back without submitting. All edits will be kept."],
  ["仅还原当前章节并保留其他章节编辑：只放弃本章修订，其他章节的编辑继续保留。", "Revert this chapter and keep other edits. Only revisions in this chapter will be discarded."],
  ["仅提交本章并保留其他章节编辑：只提交本章修订，其他章节的编辑继续保留。", "Submit this chapter and keep other edits. Only revisions in this chapter will be submitted."],
  ["本次操作会结束本轮审阅，无法同时保留其他章节编辑，请先返回处理其他章节。", "This action ends the review. Go back and review the other chapters first to keep your edits."],
  ["放弃其他章节编辑并还原当前章节：丢弃上面列出的编辑，并放弃本章全部修订。", "Discard the edits listed above and revert all revisions in this chapter."],
  ["放弃其他章节编辑并提交本章：丢弃上面列出的编辑，并只提交本章修订。", "Discard the edits listed above and submit revisions in this chapter only."],
]);

const tmpDirs = [];
const passed = [];
const failures = [];

function normLocation(value) {
  return String(value).replace(/\\/g, "/");
}

function joinLines(...lines) {
  return lines.join("\n") + "\n";
}

function makeFixture({ dict = [], files = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-remediation-4b3-"));
  tmpDirs.push(dir);
  for (const rel of ["src/yanfield/components", "src/yanfield/app", "src/yanfield/lib", "client", "src/yanfield/lib/i18n/en"]) {
    fs.mkdirSync(path.join(dir, rel), { recursive: true });
  }
  const dictLines = dict.map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},`).join("\n");
  const dictSource = `import type { TranslateValue } from "../core";\nexport const editor: Record<string, TranslateValue> = {\n${dictLines}\n};\n`;
  fs.writeFileSync(path.join(dir, "src/yanfield/lib/i18n/en/editor.ts"), dictSource, "utf8");
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return dir;
}

function runChecker(dir, args = []) {
  const result = spawnSync(process.execPath, [checkI18n, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env },
    timeout: 60000,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function runJson(dir, extraArgs = []) {
  const result = runChecker(dir, ["--json", ...extraArgs]);
  let json;
  try {
    json = JSON.parse(result.stdout);
  } catch (error) {
    assert.fail(`check-i18n --json 输出无法解析（exit=${result.status}）：${result.stdout.slice(0, 400)} ${result.stderr.slice(0, 400)}`);
  }
  return { ...result, json };
}

function missingMap(json) {
  return new Map(json.missing.map((entry) => [entry.key, entry.locations.map(normLocation)]));
}

async function loadProductionCore() {
  const built = await esbuild.build({
    entryPoints: [abs("src/yanfield/lib/i18n/core.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    logLevel: "silent",
  });
  const code = built.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`);
}

async function test(name, fn) {
  try {
    const detail = await fn();
    passed.push(name);
    console.log(`  ✓ ${name}${detail ? " · " + JSON.stringify(detail) : ""}`);
  } catch (error) {
    failures.push({ name, message: error instanceof Error ? error.stack || error.message : String(error) });
    console.error(`  ✗ ${name} · ${error instanceof Error ? error.message : String(error)}`);
  }
}

try {
  await test("01 标准 t() 调用", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T01.tsx": `import { t } from "@/lib/i18n";\nexport function T01() {\n  return <p>{t("标准调用缺失")}</p>;\n}\n`,
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "缺失词条必须非零退出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()], ["标准调用缺失"]);
    assert.deepEqual(missing.get("标准调用缺失"), ["src/yanfield/components/T01.tsx:3"]);
    return { missing: [...missing.keys()] };
  });

  await test("02 标准 tr() 调用", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T02.tsx": `import { useT } from "@/lib/i18n";\nexport function T02() {\n  const tr = useT();\n  return tr("标准tr缺失");\n}\n`,
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1);
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()], ["标准tr缺失"]);
    assert.deepEqual(missing.get("标准tr缺失"), ["src/yanfield/components/T02.tsx:4"]);
    return { missing: [...missing.keys()] };
  });

  await test("03 translator=useT() 绑定可识别", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T03.tsx": `import { useT } from "@/lib/i18n";\nexport function T03() {\n  const translator = useT();\n  return translator("translator绑定缺失");\n}\n`,
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1);
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()], ["translator绑定缺失"]);
    assert.deepEqual(missing.get("translator绑定缺失"), ["src/yanfield/components/T03.tsx:4"]);
    return { missing: [...missing.keys()] };
  });

  await test("04 自定义局部翻译函数名", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T04.tsx": `import { useT } from "@/lib/i18n";\nexport function T04() {\n  const translate = useT();\n  return translate("自定义名称缺失");\n}\n`,
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1);
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()], ["自定义名称缺失"]);
    assert.deepEqual(missing.get("自定义名称缺失"), ["src/yanfield/components/T04.tsx:4"]);
    return { missing: [...missing.keys()] };
  });

  await test("05 useT 导入别名与命名空间导入", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T05a.tsx": `import { useT as useUiTranslate } from "@/lib/i18n";\nexport function T05a() {\n  const t2 = useUiTranslate();\n  return t2("导入别名缺失");\n}\n`,
        "src/yanfield/components/T05b.tsx": `import * as i18n from "@/lib/i18n";\nexport function T05b() {\n  const t3 = i18n.useT();\n  return t3("命名空间绑定缺失") + i18n.t("命名空间缺失");\n}\n`,
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1);
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()].sort(), ["命名空间绑定缺失", "命名空间缺失", "导入别名缺失"].sort());
    assert.deepEqual(missing.get("导入别名缺失"), ["src/yanfield/components/T05a.tsx:4"]);
    assert.deepEqual(missing.get("命名空间绑定缺失"), ["src/yanfield/components/T05b.tsx:4"]);
    assert.deepEqual(missing.get("命名空间缺失"), ["src/yanfield/components/T05b.tsx:4"]);
    return { missing: [...missing.keys()] };
  });

  await test("06 单引号、双引号与跨行调用", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T06.tsx": `import { t, useT } from "@/lib/i18n";\nconst tr = useT();\nexport function T06() {\n  const a = t('单引号缺失');\n  const b = tr(\n    "跨行双引号缺失",\n    { n: 1 },\n  );\n  const c = t(\n    '跨行单引号缺失',\n  );\n  return { a, b, c };\n}\n`,
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1);
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()].sort(), ["单引号缺失", "跨行单引号缺失", "跨行双引号缺失"].sort());
    assert.deepEqual(missing.get("单引号缺失"), ["src/yanfield/components/T06.tsx:4"]);
    assert.deepEqual(missing.get("跨行双引号缺失"), ["src/yanfield/components/T06.tsx:5"]);
    assert.deepEqual(missing.get("跨行单引号缺失"), ["src/yanfield/components/T06.tsx:9"]);
    return { missing: [...missing.keys()] };
  });

  await test("07 无插值模板字符串识别且插值模板不误判", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T07.tsx": `import { t, useT } from "@/lib/i18n";\nconst x = 1;\nexport function T07() {\n  const tr = useT();\n  const a = t(\`无插值模板缺失\`);\n  const b = tr(\`动态模板\${x}缺失\`);\n  return { a, b };\n}\n`,
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1);
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()], ["无插值模板缺失"]);
    assert.deepEqual(missing.get("无插值模板缺失"), ["src/yanfield/components/T07.tsx:5"]);
    assert.equal(missing.has("动态模板${x}缺失"), false, "含插值的动态模板不得被当成静态词条");
    return { missing: [...missing.keys()] };
  });

  await test("08 普通同名函数不得误报", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T08.tsx": `export function ordinary() {\n  function t(key: string) { return key; }\n  const tr = (key: string) => key;\n  const translator = (key: string) => key;\n  return [t("普通同名函数中文"), tr("普通箭头函数中文"), translator("普通译名函数中文")];\n}\n`,
        "src/yanfield/components/T08b.ts": `function t(key: string) { return key; }\nfunction tr(key: string) { return key; }\nexport const value = t("模块普通t中文") + tr("模块普通tr中文");\n`,
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 0, "普通同名函数不应产生缺失词条：" + JSON.stringify(json.missing));
    assert.deepEqual(json.missing, []);
    assert.equal(json.usedKeys, 0, "普通同名函数调用不得计入已用翻译键");
    return { usedKeys: json.usedKeys, missing: json.missing.length };
  });

  await test("09 局部作用域遮蔽不得误报", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T09.tsx": `import { t, useT } from "@/lib/i18n";\n\nexport function Outer() {\n  const tr = useT();\n  function inner() {\n    const tr = (key: string) => key;\n    function t(key: string) { return key; }\n    return tr("局部变量遮蔽中文") + t("局部函数遮蔽中文");\n  }\n  return inner() + tr("外层真实翻译中文");\n}\n`,
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "外层真实翻译缺失词条必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()], ["外层真实翻译中文"]);
    assert.deepEqual(missing.get("外层真实翻译中文"), ["src/yanfield/components/T09.tsx:10"]);
    assert.equal(missing.has("局部变量遮蔽中文"), false);
    assert.equal(missing.has("局部函数遮蔽中文"), false);
    return { missing: [...missing.keys()] };
  });

  await test("10 缺失英文键非零退出、准确行号与同位置去重", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/Missing.tsx": `import { t } from "@/lib/i18n";\nexport function Missing() {\n  t("同一行重复缺失"); t("同一行重复缺失");\n  return t("换行缺失");\n}\n`,
      },
    });
    const { status, json, stdout } = runJson(dir);
    assert.equal(status, 1, "缺失必须非零退出");
    const missing = missingMap(json);
    assert.deepEqual(missing.get("同一行重复缺失"), ["src/yanfield/components/Missing.tsx:3"], "同一调用位置必须去重");
    assert.deepEqual(missing.get("换行缺失"), ["src/yanfield/components/Missing.tsx:4"]);
    const plain = runChecker(dir);
    assert.equal(plain.status, 1);
    assert.ok(plain.stdout.includes('MISSING "换行缺失"  <- src/yanfield/components/Missing.tsx:4') || plain.stdout.includes('MISSING "换行缺失"  <- src\\yanfield\\components\\Missing.tsx:4'), "普通输出必须包含准确文件与行号：" + plain.stdout);
    assert.ok(stdout.includes("Missing.tsx"));
    return { missing: [...missing.entries()] };
  });

  await test("11 已有英文词条与重复键检查不退化", async () => {
    const okDir = makeFixture({
      dict: [["已有词条", "Existing entry"]],
      files: { "src/yanfield/components/T11.ts": `import { t } from "@/lib/i18n";\nexport const value = t("已有词条");\n` },
    });
    const ok = runJson(okDir);
    assert.equal(ok.status, 0);
    assert.equal(ok.json.dictKeys, 1);
    assert.equal(ok.json.usedKeys, 1);
    assert.deepEqual(ok.json.missing, []);
    assert.deepEqual(ok.json.duplicates, []);
    assert.equal(ok.json.unusedCount, 0);

    const dupDir = makeFixture({
      dict: [["重复键", "First"], ["重复键", "Second"]],
    });
    const dup = runJson(dupDir);
    assert.equal(dup.status, 1, "重复键必须非零退出");
    assert.deepEqual(dup.json.missing, []);
    assert.deepEqual(dup.json.duplicates, ["editor.ts: 重复键"]);
    const plain = runChecker(dupDir);
    assert.equal(plain.status, 1);
    assert.ok(plain.stderr.includes("duplicate dictionary keys: 1"), plain.stderr);
    assert.ok(plain.stderr.includes("DUPLICATE editor.ts: 重复键"), plain.stderr);
    return { existing: ok.json, duplicates: dup.json.duplicates };
  });

  await test("12 全部 21 条在生产翻译内核中返回英文", async () => {
    const core = await loadProductionCore();
    const wrong = [];
    for (const [key, expected] of ENTRY_TRANSLATIONS) {
      const actual = core.translateFor("en", key);
      if (actual !== expected) wrong.push({ key, expected, actual });
      assert.equal(core.hasTranslation(key), true, `词典必须收录：${key}`);
      assert.notEqual(actual, key, `英文环境不得回退中文：${key}`);
      assert.equal(/[\u3400-\u9fff]/.test(actual), false, `英文译文不得残留中文：${key} -> ${actual}`);
    }
    assert.deepEqual(wrong, [], "21 条英文映射必须全部精确匹配");
    return { count: ENTRY_TRANSLATIONS.size };
  });

  await test("13 中文环境保持原文", async () => {
    const core = await loadProductionCore();
    for (const key of ENTRY_TRANSLATIONS.keys()) {
      assert.equal(core.translateFor("zh", key), key, `中文环境必须保持原文：${key}`);
    }
    core.installLocaleBridge({
      getLocale: () => "zh",
      subscribe: () => () => {},
    });
    try {
      for (const key of ENTRY_TRANSLATIONS.keys()) {
        assert.equal(core.t(key), key, `中文桥接下 t() 必须保持原文：${key}`);
      }
    } finally {
      core.installLocaleBridge({
        getLocale: () => "zh",
        subscribe: () => () => {},
      });
    }
    return { count: ENTRY_TRANSLATIONS.size };
  });

  await test("14 作者输入内容不参与翻译", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/AuthorProse.tsx": `const authorInput = "作者输入的私人正文不应被扫描";\nexport function AuthorProse() {\n  return <p title={authorInput}>作者在正文里写的未收录中文，不是界面文案。</p>;\n}\n`,
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 0, "作者正文或 JSX 文本不得被当成翻译词条：" + JSON.stringify(json.missing));
    assert.equal(json.usedKeys, 0);
    assert.deepEqual(json.missing, []);
    const core = await loadProductionCore();
    const prose = "作者输入的私人正文不应被扫描";
    assert.equal(core.translateFor("en", prose), prose, "未收录的作者正文必须原样保留");
    return { usedKeys: json.usedKeys, prosePreserved: true };
  });

  await test("15 实际项目词典、扫描数量、AgentReview 绑定与登记", async () => {
    const { status, json } = runJson(root);
    assert.equal(status, 0, "实际项目 check-i18n 必须通过");
    assert.ok(json.dictKeys >= 4989, `完整词典数量不得少于已确认基线 4989：${json.dictKeys}`);
    assert.ok(json.usedKeys >= 3071, `已用键数量不得退化：${json.usedKeys}`);
    assert.deepEqual(json.missing, [], "实际项目缺失词条必须为 0");
    assert.deepEqual(json.duplicates, [], "实际项目不得存在重复词典键");
    const unused = new Set(Object.values(json.unusedByFile).flat());
    for (const key of ENTRY_TRANSLATIONS.keys()) {
      assert.equal(unused.has(key), false, `新增词条必须被扫描为实际使用：${key}`);
    }
    const reviewSrc = fs.readFileSync(abs("src/yanfield/components/editor/AgentReview.tsx"), "utf8");
    assert.ok(/const\s+t\s*=\s*useT\(\)\s*;/.test(reviewSrc), "AgentReview 必须绑定 const t = useT()");
    assert.equal(/\btranslator\b/.test(reviewSrc), false, "AgentReview 不得残留 translator 绑定或调用");
    const checkerSrc = fs.readFileSync(checkI18n, "utf8");
    assert.ok(checkerSrc.includes('import ts from "typescript"'), "检查器必须使用仓库已有 TypeScript 依赖");
    assert.ok(checkerSrc.includes("ts.createSourceFile"), "检查器必须通过 TypeScript AST 解析源码");
    assert.equal(/require\(["']/.test(checkerSrc), false, "检查器不得引入额外第三方依赖");
    const pkg = JSON.parse(fs.readFileSync(abs("package.json"), "utf8"));
    assert.ok(pkg.scripts["test:audit"].includes("node scripts/audit-remediation-4b3.test.mjs"), "4b3 静态测试必须登记到 test:audit");
    return {
      dictKeys: json.dictKeys,
      usedKeys: json.usedKeys,
      unusedCount: json.unusedCount,
      missing: json.missing.length,
      duplicates: json.duplicates.length,
    };
  });

  await test("16 函数参数默认值中的 t() 调用", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T16.tsx": joinLines(
          'import { t } from "@/lib/i18n";',
          'export function T16(label = t("参数默认值缺失")) {',
          "  return label;",
          "}",
          'export function T16b({ text = t("参数解构默认值缺失") }: { text?: string } = {}) {',
          "  return text;",
          "}",
          'export const makeT16 = (x = t("箭头默认值缺失")) => x;',
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "参数默认值中的缺失词条必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()].sort(), ["参数默认值缺失", "参数解构默认值缺失", "箭头默认值缺失"].sort());
    assert.deepEqual(missing.get("参数默认值缺失"), ["src/yanfield/components/T16.tsx:2"]);
    assert.deepEqual(missing.get("参数解构默认值缺失"), ["src/yanfield/components/T16.tsx:5"]);
    assert.deepEqual(missing.get("箭头默认值缺失"), ["src/yanfield/components/T16.tsx:8"]);
    return { missing: [...missing.entries()] };
  });

  await test("17 对象解构默认值中的 tr() 调用", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T17.tsx": joinLines(
          'import { useT } from "@/lib/i18n";',
          "export function T17(input: { a?: string }) {",
          "  const tr = useT();",
          '  const { a = tr("解构默认值缺失") } = input;',
          "  return a;",
          "}",
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "对象解构默认值中的缺失词条必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()], ["解构默认值缺失"]);
    assert.deepEqual(missing.get("解构默认值缺失"), ["src/yanfield/components/T17.tsx:4"]);
    return { missing: [...missing.entries()] };
  });

  await test("18 嵌套解构与数组默认值", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T18.tsx": joinLines(
          'import { t } from "@/lib/i18n";',
          "export function T18(input: any) {",
          '  const { a: { b = t("嵌套解构默认值缺失") } = {} } = input;',
          '  const [first = t("数组解构默认值缺失")] = [] as string[];',
          '  const { c: [second = t("混合解构默认值缺失")] = [] } = input;',
          "  return [b, first, second];",
          "}",
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "嵌套解构与数组默认值中的缺失词条必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()].sort(), ["嵌套解构默认值缺失", "数组解构默认值缺失", "混合解构默认值缺失"].sort());
    assert.deepEqual(missing.get("嵌套解构默认值缺失"), ["src/yanfield/components/T18.tsx:3"]);
    assert.deepEqual(missing.get("数组解构默认值缺失"), ["src/yanfield/components/T18.tsx:4"]);
    assert.deepEqual(missing.get("混合解构默认值缺失"), ["src/yanfield/components/T18.tsx:5"]);
    return { missing: [...missing.entries()] };
  });

  await test("19 useT() 直接调用", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T19a.tsx": joinLines(
          'import { useT, useT as useTr } from "@/lib/i18n";',
          'export function T19a() { return useT()("直接调用缺失"); }',
          'export function T19b() { return useTr()("别名直接调用缺失"); }',
        ),
        "src/yanfield/components/T19b.tsx": joinLines(
          "function useT() { return (key: string) => key; }",
          'export function T19c() { return useT()("普通同名useT中文"); }',
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "useT() 直接调用中的缺失词条必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()].sort(), ["直接调用缺失", "别名直接调用缺失"].sort());
    assert.deepEqual(missing.get("直接调用缺失"), ["src/yanfield/components/T19a.tsx:2"]);
    assert.deepEqual(missing.get("别名直接调用缺失"), ["src/yanfield/components/T19a.tsx:3"]);
    assert.equal(json.usedKeys, 2, "普通同名 useT 调用不得计入翻译键");
    return { missing: [...missing.keys()], usedKeys: json.usedKeys };
  });

  await test("20 命名空间解构 t 的别名", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T20.tsx": joinLines(
          'import * as loc from "@/lib/i18n";',
          "const { t: label } = loc;",
          'export function T20a() { return label("命名空间解构缺失"); }',
          "const { t } = loc;",
          'export function T20b() { return t("命名空间直接解构缺失"); }',
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "命名空间解构 t 的别名调用必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()].sort(), ["命名空间解构缺失", "命名空间直接解构缺失"].sort());
    assert.deepEqual(missing.get("命名空间解构缺失"), ["src/yanfield/components/T20.tsx:3"]);
    assert.deepEqual(missing.get("命名空间直接解构缺失"), ["src/yanfield/components/T20.tsx:5"]);
    return { missing: [...missing.entries()] };
  });

  await test("21 显式 typeof t 属性调用", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T21.tsx": joinLines(
          'import { t } from "@/lib/i18n";',
          "function show(obj: { t: typeof t }) {",
          '  return obj.t("显式属性缺失");',
          "}",
          "function shadow(t: number, obj: { t: typeof t }) {",
          '  return obj.t("遮蔽typeof不得误报");',
          "}",
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "显式 typeof t 属性调用必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()], ["显式属性缺失"]);
    assert.deepEqual(missing.get("显式属性缺失"), ["src/yanfield/components/T21.tsx:3"]);
    assert.equal(missing.has("遮蔽typeof不得误报"), false, "被形参遮蔽的 typeof t 不得误报");
    return { missing: [...missing.keys()] };
  });

  await test("22 继承接口 Translate 属性", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T22.tsx": joinLines(
          'import type { Translate } from "@/lib/i18n";',
          "interface Common { t: Translate; }",
          "interface Child extends Common { label: string; }",
          "interface GrandChild extends Child { extra: number; }",
          'function paint({ t }: Child) { return t("继承接口缺失"); }',
          'function paint2({ t }: GrandChild) { return t("多层继承缺失"); }',
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "继承接口中的 t 属性调用必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()].sort(), ["继承接口缺失", "多层继承缺失"].sort());
    assert.deepEqual(missing.get("继承接口缺失"), ["src/yanfield/components/T22.tsx:5"]);
    assert.deepEqual(missing.get("多层继承缺失"), ["src/yanfield/components/T22.tsx:6"]);
    return { missing: [...missing.entries()] };
  });

  await test("23 普通函数类型 format:(string)=>string 不误报", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T23.tsx": joinLines(
          "export function render(text: string, format: (key: string) => string) {",
          '  return format("普通格式化回调中文") + text;',
          "}",
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 0, "普通格式化回调不得被当成翻译函数：" + JSON.stringify(json.missing));
    assert.equal(json.usedKeys, 0, "普通格式化回调不得计入翻译键");
    assert.deepEqual(json.missing, []);
    return { usedKeys: json.usedKeys, missing: json.missing.length };
  });

  await test("24 普通编码处理回调不误报", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T24.tsx": joinLines(
          "type Mapper = (key: string) => string;",
          "const upper: Mapper = (key) => key.toUpperCase();",
          "export function run(mapper: Mapper, text: string) {",
          '  return mapper("普通编码处理中文") + text;',
          "}",
          "export function run2(opts: { encode: (key: string) => string }) {",
          '  return opts.encode("对象回调中文");',
          "}",
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 0, "普通编码处理回调不得被当成翻译函数：" + JSON.stringify(json.missing));
    assert.equal(json.usedKeys, 0);
    assert.deepEqual(json.missing, []);
    return { usedKeys: json.usedKeys, missing: json.missing.length };
  });

  await test("25 形参 t 遮蔽外层真实 t", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T25.tsx": joinLines(
          'import { t } from "@/lib/i18n";',
          "export function shadow(t: (key: string) => string) {",
          '  return t("形参遮蔽中文");',
          "}",
          'export function real() { return t("外层真实缺失"); }',
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "外层真实翻译缺失必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()], ["外层真实缺失"]);
    assert.deepEqual(missing.get("外层真实缺失"), ["src/yanfield/components/T25.tsx:5"]);
    assert.equal(missing.has("形参遮蔽中文"), false, "函数类型形参 t 必须遮蔽外层翻译");
    return { missing: [...missing.keys()] };
  });

  await test("26 switch 局部同名函数遮蔽", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T26.tsx": joinLines(
          'import { t } from "@/lib/i18n";',
          "export function sw(mode: string) {",
          "  switch (mode) {",
          '    case "a":',
          "      function t(key: string) { return key; }",
          '      return t("switch局部中文");',
          "  }",
          '  return t("switch外层真实缺失");',
          "}",
          "export function sw2(mode: string) {",
          "  switch (mode) {",
          '    case "b": {',
          "      function t(key: string) { return key; }",
          '      return t("switch块局部中文");',
          "    }",
          "  }",
          '  return t("switch块外层真实缺失");',
          "}",
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "switch 外层真实翻译缺失必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()].sort(), ["switch外层真实缺失", "switch块外层真实缺失"].sort());
    assert.deepEqual(missing.get("switch外层真实缺失"), ["src/yanfield/components/T26.tsx:8"]);
    assert.deepEqual(missing.get("switch块外层真实缺失"), ["src/yanfield/components/T26.tsx:17"]);
    assert.equal(missing.has("switch局部中文"), false, "switch 局部同名函数必须遮蔽");
    assert.equal(missing.has("switch块局部中文"), false, "switch 块内同名函数必须遮蔽");
    return { missing: [...missing.entries()] };
  });

  await test("27 本地自定义 Translate 类型不误报", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T27.tsx": joinLines(
          "type Translate = (key: string) => string;",
          "export function local(label: Translate) {",
          '  return label("本地自定义类型中文");',
          "}",
          "interface Translate2 { (key: string): string }",
          "export function local2(label: Translate2) {",
          '  return label("本地接口类型中文");',
          "}",
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 0, "本地同名 Translate 类型不得被当成 i18n Translate：" + JSON.stringify(json.missing));
    assert.equal(json.usedKeys, 0);
    assert.deepEqual(json.missing, []);
    return { usedKeys: json.usedKeys, missing: json.missing.length };
  });

  await test("28 真实 useT 传入辅助函数第0个参数", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T28.tsx": joinLines(
          'import { useT } from "@/lib/i18n";',
          "function useFieldSpecs(label: (key: string) => string) {",
          '  return [label("辅助第0参数缺失"), label("辅助第0参数第二条缺失")];',
          "}",
          "function neverCalled(format: (key: string) => string) {",
          '  return format("未被翻译调用中文");',
          "}",
          "export function T28() {",
          "  const tr = useT();",
          "  return useFieldSpecs(tr);",
          "}",
          "function useX(tr2: (key: string) => string) {",
          '  return tr2("直接传hook缺失");',
          "}",
          "export function T28b() { return useX(useT()); }",
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "真实 useT 传入辅助函数第0个参数中的缺失词条必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()].sort(), ["辅助第0参数缺失", "辅助第0参数第二条缺失", "直接传hook缺失"].sort());
    assert.deepEqual(missing.get("辅助第0参数缺失"), ["src/yanfield/components/T28.tsx:3"]);
    assert.deepEqual(missing.get("辅助第0参数第二条缺失"), ["src/yanfield/components/T28.tsx:3"]);
    assert.deepEqual(missing.get("直接传hook缺失"), ["src/yanfield/components/T28.tsx:13"]);
    assert.equal(missing.has("未被翻译调用中文"), false, "未被真实翻译调用传入的辅助函数参数不得计入");
    return { missing: [...missing.entries()] };
  });

  await test("29 真实 useT 传入辅助函数非第0个参数", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T29.tsx": joinLines(
          'import { useT } from "@/lib/i18n";',
          "function describe(storage: string, tr: (key: string) => string) {",
          '  return storage + tr("非第0参数缺失");',
          "}",
          "function decode(text: string, format: (key: string) => string) {",
          '  return text + format("位置错配不得计入");',
          "}",
          "export function T29() {",
          "  const tr = useT();",
          '  return describe("os", tr) + decode("x", (key: string) => key);',
          "}",
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "非第0个真实翻译参数中的缺失词条必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()], ["非第0参数缺失"]);
    assert.deepEqual(missing.get("非第0参数缺失"), ["src/yanfield/components/T29.tsx:3"]);
    assert.equal(missing.has("位置错配不得计入"), false, "未被翻译实参传入的位置不得传播");
    return { missing: [...missing.entries()] };
  });

  await test("30 循环类型与多层别名不得无限递归", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T30.tsx": joinLines(
          'import type { Translate } from "@/lib/i18n";',
          "type L1 = L2;",
          "type L2 = L3;",
          "type L3 = Translate;",
          "interface CycleA extends CycleB { label: string; }",
          "interface CycleB extends CycleA { extra: string; }",
          "type SelfAlias = SelfAlias;",
          'function aliasFn(label: L1) { return label("多层别名缺失"); }',
          "function cycleFn(obj: CycleA, fn: (key: string) => string) {",
          '  return obj.label + obj.extra + fn("循环类型不得误报");',
          "}",
          'function cycleProp(obj: CycleA) { return obj.t("循环继承不得误报"); }',
          "function directCycle(x: SelfAlias) { return x; }",
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "多层别名中的翻译类型必须被识别");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()], ["多层别名缺失"]);
    assert.deepEqual(missing.get("多层别名缺失"), ["src/yanfield/components/T30.tsx:8"]);
    assert.equal(missing.has("循环类型不得误报"), false, "循环类型中的普通函数类型不得误报");
    assert.equal(missing.has("循环继承不得误报"), false, "循环继承接口不得误报且不得无限递归");
    return { missing: [...missing.entries()] };
  });

  await test("31 生产项目已确认翻译调用位置覆盖对比", async () => {
    const { status, json } = runJson(root, ["--with-locations"]);
    assert.equal(status, 0, "实际项目 check-i18n 必须通过：" + JSON.stringify(json.missing?.slice(0, 3)));
    assert.ok(json.dictKeys >= 4989, `词典数量不得低于已确认基线 4989：${json.dictKeys}`);
    assert.ok(json.usedKeys >= 3390, `真实翻译键数量不得低于 R2 修复前基线 3390：${json.usedKeys}`);
    assert.ok(json.used && typeof json.used === "object", "必须支持 --with-locations 输出使用位置");
    const totalLocations = Object.values(json.used).reduce((sum, list) => sum + list.length, 0);
    assert.ok(totalLocations >= 4372, `真实翻译调用位置数量不得低于 R2 修复前基线 4372：${totalLocations}`);
    const expectedLocations = [
      ["书名", "src/yanfield/components/library/CreateNovelDialog.tsx:114"],
      ["书名", "src/yanfield/components/library/EditNovelDialog.tsx:156"],
      ["例如：更漏亭", "src/yanfield/components/library/CreateNovelDialog.tsx:115"],
      ["例如：更漏亭", "src/yanfield/components/library/EditNovelDialog.tsx:157"],
      ["类型", "src/yanfield/components/library/CreateNovelDialog.tsx:120"],
      ["一句话简介", "src/yanfield/components/library/CreateNovelDialog.tsx:125"],
      ["出现在封面与书架上", "src/yanfield/components/library/CreateNovelDialog.tsx:126"],
      ["作品简介", "src/yanfield/components/library/CreateNovelDialog.tsx:133"],
      ["这本书讲什么？主角是谁？想写出什么感觉？", "src/yanfield/components/library/CreateNovelDialog.tsx:134"],
      ["初始卷（可选）", "src/yanfield/components/library/CreateNovelDialog.tsx:141"],
      ["例如：第一卷 · 退潮", "src/yanfield/components/library/CreateNovelDialog.tsx:142"],
      ["留空则稍后在大纲里创建", "src/yanfield/components/library/CreateNovelDialog.tsx:143"],
      ["类型", "src/yanfield/components/library/EditNovelDialog.tsx:161"],
      ["一句话简介", "src/yanfield/components/library/EditNovelDialog.tsx:166"],
      ["出现在封面与书架上", "src/yanfield/components/library/EditNovelDialog.tsx:167"],
      ["作品简介", "src/yanfield/components/library/EditNovelDialog.tsx:174"],
      ["这本书讲什么？主角是谁？想写出什么感觉？", "src/yanfield/components/library/EditNovelDialog.tsx:175"],
      ["全书目标字数", "src/yanfield/components/library/EditNovelDialog.tsx:182"],
      ["0 表示不设置", "src/yanfield/components/library/EditNovelDialog.tsx:183"],
      ["访问令牌由系统凭据库加密保存", "src/yanfield/components/settings/CloudSyncSection.tsx:26"],
      ["当前系统不支持系统凭据库，访问令牌以明文保存在本机偏好文件", "src/yanfield/components/settings/CloudSyncSection.tsx:27"],
      ["尚未保存访问令牌", "src/yanfield/components/settings/CloudSyncSection.tsx:28"],
    ];
    for (const [key, location] of expectedLocations) {
      const locations = json.used[key] ?? [];
      assert.ok(locations.includes(location), `生产调用位置缺失：${key} @ ${location}，实际=${JSON.stringify(locations)}`);
    }
    assert.equal(expectedLocations.length, 22, "三处真实传播链必须逐条断言 22 个调用位置");
    return { usedKeys: json.usedKeys, totalLocations, checked: expectedLocations.length };
  });


  await test("32 主审组合夹具：正反来源与遮蔽", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T32.ts": joinLines(
          'import { t } from "@/lib/i18n";',
          'import * as loc from "@/lib/i18n";',
          'function show(label: (s: string) => string) { return label("真一"); }',
          "show(loc.t);",
          'function byDefault(label = t) { return label("真二"); }',
          "byDefault();",
          "type Label = typeof t;",
          'function byAlias(t: number, label: Label) { return label("真三") + t; }',
          "byAlias(1, t);",
          "const { t: format } = { t: (s: string) => s };",
          'format("假一");',
          'function local() { const { t } = { t: (s: string) => s }; return t("假二"); }',
          'function shadow(loc: {t: (s: string) => string}, obj: {t: typeof loc.t}) { return obj.t("假三"); }',
          'function defaults({ t } = { t: (s: string) => s }) { return t("假四"); }',
          "local(); shadow({t:format}, {t:format}); defaults();",
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "组合夹具中的真实缺失必须非零退出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()].sort(), ["真一", "真二", "真三"].sort());
    assert.deepEqual(missing.get("真一"), ["src/yanfield/components/T32.ts:3"], "真一必须位于 show 函数体第 3 行");
    assert.deepEqual(missing.get("真二"), ["src/yanfield/components/T32.ts:5"], "真二必须位于 byDefault 函数体第 5 行");
    assert.deepEqual(missing.get("真三"), ["src/yanfield/components/T32.ts:8"], "真三必须位于 byAlias 函数体第 8 行");
    assert.equal(json.usedKeys, 3, "假一至假四均不得计入 usedKeys：" + JSON.stringify([...missing.keys()]));
    assert.equal(missing.has("假一") || missing.has("假二") || missing.has("假三") || missing.has("假四"), false);
    return { missing: [...missing.keys()], usedKeys: json.usedKeys };
  });

  await test("33 命名空间成员参数传播与普通对象区分", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T33.ts": joinLines(
          'import * as loc from "@/lib/i18n";',
          'function showA(label: (s: string) => string) { return label("命名空间成员缺失A"); }',
          'function showB(label: (s: string) => string) { return label("别名命名空间成员缺失B"); }',
          "const alias = loc;",
          "showA(loc.t);",
          "showB(alias.t);",
          "const plain = { t: (s: string) => s };",
          'function showC(label: (s: string) => string) { return label("普通对象成员不得误报"); }',
          "showC(plain.t);",
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "命名空间成员参数传播后的缺失必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()].sort(), ["命名空间成员缺失A", "别名命名空间成员缺失B"].sort());
    assert.deepEqual(missing.get("命名空间成员缺失A"), ["src/yanfield/components/T33.ts:2"]);
    assert.deepEqual(missing.get("别名命名空间成员缺失B"), ["src/yanfield/components/T33.ts:3"]);
    assert.equal(json.usedKeys, 2, "普通对象成员 plain.t 不得计入翻译键");
    assert.equal(missing.has("普通对象成员不得误报"), false);
    return { missing: [...missing.entries()], usedKeys: json.usedKeys };
  });

  await test("34 默认参数翻译绑定与普通默认回调", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T34.ts": joinLines(
          'import { t, useT } from "@/lib/i18n";',
          'import * as loc from "@/lib/i18n";',
          'function fromT(label = t) { return label("默认参数t缺失"); }',
          'function fromNs(label = loc.t) { return label("默认参数命名空间缺失"); }',
          'function fromHook(label = useT()) { return label("默认参数useT缺失"); }',
          'function ordinary(label = (s: string) => s) { return label("普通默认回调不得误报"); }',
          'function shadowed(t = (s: string) => s, label = t) { return label("形参遮蔽默认值不得误报"); }',
          'function selfRef(label = label) { return label("自引用默认值不得误报"); }',
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "默认参数翻译绑定中的缺失必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()].sort(), ["默认参数t缺失", "默认参数命名空间缺失", "默认参数useT缺失"].sort());
    assert.deepEqual(missing.get("默认参数t缺失"), ["src/yanfield/components/T34.ts:3"]);
    assert.deepEqual(missing.get("默认参数命名空间缺失"), ["src/yanfield/components/T34.ts:4"]);
    assert.deepEqual(missing.get("默认参数useT缺失"), ["src/yanfield/components/T34.ts:5"]);
    assert.equal(json.usedKeys, 3, "普通回调、被形参遮蔽与自引用默认值不得计入");
    return { missing: [...missing.entries()], usedKeys: json.usedKeys };
  });

  await test("35 typeof 类型别名作用域与遮蔽参数", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T35.ts": joinLines(
          'import { t } from "@/lib/i18n";',
          "type Label = typeof t;",
          'function useAlias(label: Label) { return label("别名类型缺失"); }',
          'function withShadowParam(t: number, label: Label) { return label("遮蔽参数别名缺失") + t; }',
          "const localT = (s: string) => s;",
          "type LocalLabel = typeof localT;",
          'function useLocal(label: LocalLabel) { return label("本地非翻译别名不得误报"); }',
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "模块级别名类型中的翻译调用必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()].sort(), ["别名类型缺失", "遮蔽参数别名缺失"].sort());
    assert.deepEqual(missing.get("别名类型缺失"), ["src/yanfield/components/T35.ts:3"]);
    assert.deepEqual(missing.get("遮蔽参数别名缺失"), ["src/yanfield/components/T35.ts:4"]);
    assert.equal(json.usedKeys, 2, "本地非翻译别名不得计入");
    return { missing: [...missing.entries()], usedKeys: json.usedKeys };
  });

  await test("36 解构兜底不按名称误报且保留可证明来源", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T36.ts": joinLines(
          'import * as loc from "@/lib/i18n";',
          'import { useT } from "@/lib/i18n";',
          "const { t: fromObj } = { t: (s: string) => s };",
          'fromObj("对象字面量普通函数不得误报");',
          'function fromParam({ t }: { t: (s: string) => string }) { return t("类型化普通解构不得误报"); }',
          'function untyped({ t }: any) { return t("无类型普通解构不得误报"); }',
          "const { t: fromNs } = loc;",
          'fromNs("命名空间解构缺失");',
          "const { t: fromConstructed } = { t: useT() };",
          'fromConstructed("可证明对象来源缺失");',
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "可证明来源的解构翻译调用必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()].sort(), ["命名空间解构缺失", "可证明对象来源缺失"].sort());
    assert.deepEqual(missing.get("命名空间解构缺失"), ["src/yanfield/components/T36.ts:8"]);
    assert.deepEqual(missing.get("可证明对象来源缺失"), ["src/yanfield/components/T36.ts:10"]);
    assert.equal(json.usedKeys, 2, "普通对象字面量/普通类型解构不得计入");
    for (const fake of ["对象字面量普通函数不得误报", "类型化普通解构不得误报", "无类型普通解构不得误报"]) {
      assert.equal(missing.has(fake), false, `不得误报：${fake}`);
    }
    return { missing: [...missing.entries()], usedKeys: json.usedKeys };
  });

  await test("37 typeof 命名空间成员遮蔽与别名", async () => {
    const dir = makeFixture({
      files: {
        "src/yanfield/components/T37.ts": joinLines(
          'import * as loc from "@/lib/i18n";',
          "const ns = loc;",
          "type RealLabel = typeof loc.t;",
          "type AliasLabel = typeof ns.t;",
          'function real(obj: { t: RealLabel }) { return obj.t("真实命名空间typeof缺失"); }',
          'function viaAlias(obj: { t: AliasLabel }) { return obj.t("命名空间别名typeof缺失"); }',
          'function shadow(loc: { t: (s: string) => string }, obj: { t: typeof loc.t }) { return obj.t("遮蔽命名空间typeof不得误报"); }',
          'function shadowAlias(ns: { t: (s: string) => string }, obj: { t: typeof ns.t }) { return obj.t("遮蔽命名空间别名不得误报"); }',
        ),
      },
    });
    const { status, json } = runJson(dir);
    assert.equal(status, 1, "真实命名空间 typeof 属性调用必须被检出");
    const missing = missingMap(json);
    assert.deepEqual([...missing.keys()].sort(), ["真实命名空间typeof缺失", "命名空间别名typeof缺失"].sort());
    assert.deepEqual(missing.get("真实命名空间typeof缺失"), ["src/yanfield/components/T37.ts:5"]);
    assert.deepEqual(missing.get("命名空间别名typeof缺失"), ["src/yanfield/components/T37.ts:6"]);
    assert.equal(json.usedKeys, 2, "被局部形参遮蔽的命名空间 typeof 不得计入");
    assert.equal(missing.has("遮蔽命名空间typeof不得误报"), false);
    assert.equal(missing.has("遮蔽命名空间别名不得误报"), false);
    return { missing: [...missing.entries()], usedKeys: json.usedKeys };
  });

} finally {
  for (const dir of tmpDirs) {
    const resolved = path.resolve(dir);
    const tmpRoot = path.resolve(os.tmpdir());
    if (resolved.startsWith(tmpRoot + path.sep) && path.basename(resolved).startsWith("yanfield-remediation-4b3-")) {
      fs.rmSync(resolved, { recursive: true, force: true });
    }
  }
}

console.log(`[remediation-4b3] passed=${passed.length} failed=${failures.length}`);
if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`[remediation-4b3] FAILED ${failure.name}\n${failure.message}`);
  }
  process.exit(1);
}
