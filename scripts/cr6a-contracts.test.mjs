/**
 * 洁净室 Phase CR-6a 契约测试：文档、GitHub 模板、工作流与配置清零。
 *
 * Z1 文件存在与语法：22 个 docs-config 文件齐全；YAML/JSON 可被解析。
 * Z2 品牌与占位清理：18 个重写文件（及 README / package.json）0 处 ZzimaR / dsh-yanfield /
 *    DeepSeek Harness / 《潮信》 / 周晚。
 * Z3 CI 与发布门禁：ci.yml 含移动端安装、cleanroom、审计、e2e 与桌面测试；release.yml 含移动端安装与 SBOM。
 * Z4 文档断链：被重写文档中的相对链接全部可解析到仓内文件。
 * Z5 台账终态：replaced=329, pending=1 且唯一 pending 精确为 LICENSE。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const yaml = require("js-yaml");
const abs = (rel) => path.join(root, rel);
const readText = (rel) => fs.readFileSync(abs(rel), "utf8");

const DOCS_CONFIG = [
  ".github/ISSUE_TEMPLATE/bug_report.yml",
  ".github/ISSUE_TEMPLATE/config.yml",
  ".github/ISSUE_TEMPLATE/feature_request.yml",
  ".github/pull_request_template.md",
  ".github/workflows/ci.yml",
  ".github/workflows/release.yml",
  ".gitignore",
  "AGENTS.md",
  "README.md",
  "README.en.md",
  "docs/ai-and-cost.md",
  "docs/architecture.md",
  "docs/development.md",
  "docs/en/ai-and-cost.md",
  "docs/en/architecture.md",
  "docs/en/development.md",
  "docs/en/faq.md",
  "docs/en/features.md",
  "docs/faq.md",
  "docs/features.md",
  "package.json",
  "package-lock.json",
];

const REWRITTEN = [
  ...DOCS_CONFIG.filter((file) => file !== "README.md" && file !== "README.en.md" && file !== "package.json" && file !== "package-lock.json"),
];

const BRAND_SCAN = /ZzimaR|dsh-yanfield|DeepSeek Harness|《潮信》|周晚/;

/* ================================================================
 * Z1 文件存在与语法
 * ================================================================ */
{
  for (const rel of DOCS_CONFIG) {
    assert.ok(fs.existsSync(abs(rel)) && fs.statSync(abs(rel)).isFile(), `缺失 docs-config 文件: ${rel}`);
  }
  for (const rel of DOCS_CONFIG.filter((file) => file.endsWith(".yml"))) {
    const parsed = yaml.load(readText(rel));
    assert.ok(parsed && typeof parsed === "object", `YAML 解析结果不是对象: ${rel}`);
  }
  const pkg = JSON.parse(readText("package.json"));
  assert.equal(pkg.name, "yishu", "package.json name 应为 yishu");
  assert.ok(pkg.scripts["test:cleanroom"].includes("scripts/cr6a-contracts.test.mjs"), "test:cleanroom 需登记 cr6a 契约测试");
  const lock = JSON.parse(readText("package-lock.json"));
  assert.equal(lock.name, "yishu", "package-lock name 应与 package.json 一致");
  assert.equal(lock.packages[""].name, "yishu", "package-lock root package name 应为 yishu");

  const bug = yaml.load(readText(".github/ISSUE_TEMPLATE/bug_report.yml"));
  const feature = yaml.load(readText(".github/ISSUE_TEMPLATE/feature_request.yml"));
  const config = yaml.load(readText(".github/ISSUE_TEMPLATE/config.yml"));
  assert.ok(Array.isArray(bug.body) && bug.body.length >= 4, "bug_report 表单需含完整字段");
  assert.ok(Array.isArray(feature.body) && feature.body.length >= 3, "feature_request 表单需含完整字段");
  assert.equal(config.blank_issues_enabled, false, "config.yml 应关闭空白 issue");
  assert.ok(Array.isArray(config.contact_links) && config.contact_links.length >= 3, "config.yml 需提供联系入口");
  console.log("[cr6a] Z1 docs-config presence & syntax passed");
}

/* ================================================================
 * Z2 品牌与占位清理
 * ================================================================ */
{
  for (const rel of [...REWRITTEN, "README.md", "README.en.md", "package.json"]) {
    const source = readText(rel);
    const hit = BRAND_SCAN.exec(source);
    assert.equal(hit, null, `${rel} 残留旧品牌或占位文案: ${hit?.[0]}`);
  }
  for (const rel of [".github/ISSUE_TEMPLATE/bug_report.yml", ".github/ISSUE_TEMPLATE/feature_request.yml"]) {
    const source = readText(rel);
    assert.equal(/\bDSH\b|dsh\s/.test(source), false, `${rel} 仍含旧宿主措辞`);
  }
  assert.equal(/\bsite\//.test(readText(".github/workflows/ci.yml") + readText(".github/workflows/release.yml")), false, "工作流不得引用已下线的 site/ 产物");
  console.log("[cr6a] Z2 brand & legacy phrases scan passed");
}

/* ================================================================
 * Z3 CI 与发布门禁
 * ================================================================ */
{
  const ci = readText(".github/workflows/ci.yml");
  for (const needle of [
    "npm ci",
    "npm ci --prefix mobile",
    "check:cleanroom",
    "test:cleanroom",
    "check",
    "test:audit",
    "test:memory",
    "test:sync",
    "test:extended",
    "eval:ai",
    "test:p0",
    "npm test",
    "test:e2e:ui",
    "test:desktop",
    "fetch-depth: 0",
  ]) {
    assert.ok(ci.includes(needle), `ci.yml 缺少门禁: ${needle}`);
  }
  const ciParsed = yaml.load(ci);
  const jobNames = Object.keys(ciParsed.jobs ?? {});
  assert.ok(jobNames.some((name) => /windows/i.test(name)) || JSON.stringify(ciParsed.jobs).includes("windows-latest"), "ci.yml 需含 Windows 作业");

  const release = readText(".github/workflows/release.yml");
  for (const needle of [
    "npm ci",
    "npm ci --prefix mobile",
    "npm test",
    "yishu-sbom.cdx.json",
    "dist:win",
    "electron-builder",
    "gh release create",
    "SHA256SUMS-win.txt",
  ]) {
    assert.ok(release.includes(needle), `release.yml 缺少发布步骤: ${needle}`);
  }
  const releaseParsed = yaml.load(release);
  const jobs = releaseParsed.jobs ?? {};
  for (const job of ["pack", "pack-desktop-windows", "release"]) {
    assert.ok(job in jobs, `release.yml 缺少作业: ${job}`);
  }
  assert.equal(jobs.release.needs.includes("pack"), true, "release 作业需依赖 pack");
  assert.equal(jobs.release.needs.includes("pack-desktop-windows"), true, "release 作业需依赖 Windows 打包");

  const ignore = readText(".gitignore");
  for (const rule of ["node_modules/", "/dist/", "/release/", "client/styles.generated.css", "src/generated/", ".tmp-test/", "*.db", ".env", ".env.*", "*.yanfield", "/data/", "mobile/cleartext-hosts.json"]) {
    assert.ok(ignore.includes(rule), `.gitignore 遗漏规则: ${rule}`);
  }
  console.log("[cr6a] Z3 CI, release gates & gitignore passed");
}

/* ================================================================
 * Z4 文档断链检查
 * ================================================================ */
{
  const markdownFiles = [
    "AGENTS.md",
    "README.md",
    "README.en.md",
    "docs/ai-and-cost.md",
    "docs/architecture.md",
    "docs/development.md",
    "docs/faq.md",
    "docs/features.md",
    "docs/en/ai-and-cost.md",
    "docs/en/architecture.md",
    "docs/en/development.md",
    "docs/en/faq.md",
    "docs/en/features.md",
    ".github/pull_request_template.md",
  ];
  const linkPattern = /\]\(([^)\s]+)\)/g;
  let checked = 0;
  for (const rel of markdownFiles) {
    const source = readText(rel);
    for (const match of source.matchAll(linkPattern)) {
      const raw = match[1];
      if (/^(?:https?:|mailto:|#)/.test(raw)) continue;
      const target = raw.split("#")[0];
      if (!target) continue;
      const resolved = target.startsWith("/") ? path.join(root, target) : path.resolve(path.dirname(abs(rel)), target);
      assert.ok(fs.existsSync(resolved), `${rel} 存在断链: ${raw}`);
      checked += 1;
    }
  }
  assert.ok(checked >= 10, "文档相对链接数量异常");
  console.log(`[cr6a] Z4 markdown relative links passed (${checked} links)`);
}

/* ================================================================
 * Z5 台账终态
 * ================================================================ */
{
  const manifest = JSON.parse(readText("docs/cleanroom-manifest.json"));
  assert.equal(manifest.upstreamBaselineCommit, "082a52c77f3d04d55155511672794895077ad4d3", "清单基线提交必须保持不变");
  const entries = manifest.files;
  assert.equal(entries.length, 330, "台账条目数应为 330");
  const pending = entries.filter((entry) => entry.status === "pending");
  const replaced = entries.filter((entry) => entry.status === "replaced");
  const removed = entries.filter((entry) => entry.status === "removed");
  assert.equal(replaced.length, 330, `replaced 应为 330，实际 ${replaced.length}`);
  assert.equal(removed.length, 0, "removed 应为 0");
  assert.equal(pending.length, 0, "终局收尾后不应再有 pending 项");
  const licenseEntry = entries.find((item) => item.path === "LICENSE");
  assert.ok(licenseEntry, "台账缺少 LICENSE 条目");
  assert.equal(licenseEntry.status, "replaced", "LICENSE 应已完成替换");
  assert.equal(licenseEntry.contractTest, "scripts/cr6b-contracts.test.mjs", "LICENSE 契约测试应指向 cr6b");
  const cr6a = entries.filter((entry) => entry.contractTest === "scripts/cr6a-contracts.test.mjs");
  assert.equal(cr6a.length, 22, `契约测试应指向 22 个 docs-config 文件，实际 ${cr6a.length}`);
  for (const rel of DOCS_CONFIG) {
    const entry = entries.find((item) => item.path === rel);
    assert.ok(entry, `台账缺失条目: ${rel}`);
    assert.equal(entry.status, "replaced", `${rel} 状态应为 replaced`);
    assert.equal(entry.contractTest, "scripts/cr6a-contracts.test.mjs", `${rel} contractTest 应指向 cr6a`);
  }
  console.log("[cr6a] Z5 manifest terminal state passed");
}

console.log("[cr6a] all contract checks passed");
