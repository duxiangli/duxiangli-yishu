/**
 * 洁净室进度门禁：校验 `docs/cleanroom-manifest.json` 与仓库真实状态一致。
 *
 * 判定三件事：
 *  1. 覆盖完整——仍留在仓内的每一个上游继承文件都必须在台账里，不能漏记；
 *  2. 状态可信——标 `replaced` 的必须指向一个真实存在的契约测试，标 `removed` 的必须真的已删；
 *  3. 台账无幽灵——台账里不再属于上游继承集合的条目，只能是被标为 `removed` 的。
 *
 * 纯 Node、零三方依赖；只读 git，不改工作区。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST_PATH = "docs/cleanroom-manifest.json";

const PHASES = new Set(["CR-1a", "CR-1b", "CR-2", "CR-3", "CR-4", "CR-5", "docs-config"]);
const STATUSES = new Set(["pending", "replaced", "removed"]);

const failures = [];
const fail = (message) => failures.push(message);

function git(args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
}

function gitQuiet(args) {
  try {
    return git(args);
  } catch {
    return null;
  }
}

/* 1. 台账本身的结构校验 */
let manifest;
try {
  manifest = JSON.parse(readFileSync(path.join(root, MANIFEST_PATH), "utf8"));
} catch (error) {
  console.error(`[cleanroom] 无法读取 ${MANIFEST_PATH}: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

const baseline = typeof manifest.upstreamBaselineCommit === "string" ? manifest.upstreamBaselineCommit : "";
if (!/^[0-9a-f]{40}$/.test(baseline)) fail(`upstreamBaselineCommit 必须是 40 位提交哈希，实际为 ${JSON.stringify(baseline)}`);
if (Number.isNaN(Date.parse(String(manifest.generatedAt)))) fail("generatedAt 必须是可解析的 ISO 时间戳");
if (!Array.isArray(manifest.files)) fail("files 必须是数组");

const entries = Array.isArray(manifest.files) ? manifest.files : [];
const byPath = new Map();
for (const entry of entries) {
  if (!entry || typeof entry !== "object") {
    fail(`files 中出现非对象条目：${JSON.stringify(entry)}`);
    continue;
  }
  const file = entry.path;
  if (typeof file !== "string" || file === "") {
    fail(`条目缺少 path：${JSON.stringify(entry)}`);
    continue;
  }
  if (byPath.has(file)) fail(`路径重复登记：${file}`);
  byPath.set(file, entry);
  if (!PHASES.has(entry.phase)) fail(`${file}: phase 非法（${JSON.stringify(entry.phase)}）`);
  if (!STATUSES.has(entry.status)) fail(`${file}: status 非法（${JSON.stringify(entry.status)}）`);

  if (entry.status === "replaced") {
    const test = entry.contractTest;
    if (typeof test !== "string" || test === "") {
      fail(`${file}: status=replaced 必须给出 contractTest`);
    } else {
      const absolute = path.join(root, test);
      if (!existsSync(absolute) || !statSync(absolute).isFile()) {
        fail(`${file}: contractTest 指向的文件不存在（${test}）`);
      } else if (statSync(absolute).size === 0) {
        fail(`${file}: contractTest 是空文件（${test}）`);
      }
    }
  } else if (entry.contractTest !== undefined) {
    fail(`${file}: 只有 replaced 条目可以带 contractTest`);
  }
}

/* 2. 与 git 真实状态对账 */
const trackedOutput = gitQuiet(["ls-files"]);
const tracked = new Set(trackedOutput === null ? [] : trackedOutput.split("\n").filter(Boolean));
if (tracked.size === 0) fail("无法读取 git ls-files（不在 git 工作区内？）");

const hasBaseline = gitQuiet(["cat-file", "-e", `${baseline}^{commit}`]) !== null
  || gitQuiet(["fetch", "--quiet", "--depth=1", "origin", baseline]) !== null
  || gitQuiet(["cat-file", "-e", `${baseline}^{commit}`]) !== null;

let inherited = [];
let strict = false;
if (hasBaseline) {
  const tree = gitQuiet(["ls-tree", "-r", "--name-only", baseline]);
  if (tree !== null) {
    inherited = tree.split("\n").filter((file) => file && tracked.has(file));
    strict = true;
  }
}

if (strict) {
  const inheritedSet = new Set(inherited);
  for (const file of inherited) {
    if (!byPath.has(file)) fail(`漏记上游继承文件：${file}`);
  }
  for (const [file, entry] of byPath) {
    const stillInherited = inheritedSet.has(file);
    if (!stillInherited && entry.status !== "removed") {
      fail(`${file}: 已不在上游继承集合内，却没标 removed`);
    }
    if (stillInherited && entry.status === "removed") {
      fail(`${file}: 标了 removed 但文件仍在仓内`);
    }
  }
} else {
  console.warn(
    `[cleanroom] 警告：基线提交 ${baseline.slice(0, 12)} 不可用，本次只做台账自洽校验（CI 使用 fetch-depth: 0 可恢复严格校验）`,
  );
  for (const [file, entry] of byPath) {
    const present = tracked.has(file);
    if (entry.status === "removed" && present) fail(`${file}: 标了 removed 但文件仍在仓内`);
    if (entry.status !== "removed" && !present) fail(`${file}: 台账登记为在仓内，但工作区已找不到该文件`);
  }
}

/* 3. 进度汇总 */
const replaced = entries.filter((entry) => entry.status === "replaced").length;
const removed = entries.filter((entry) => entry.status === "removed").length;
const pending = entries.filter((entry) => entry.status === "pending").length;
const baselineSize = strict ? inherited.length + removed : entries.length;

if (failures.length) {
  console.error(failures.map((item) => `- ${item}`).join("\n"));
  console.error(`[cleanroom] FAILED (${failures.length} 项)`);
  process.exit(1);
}

console.log(
  `[cleanroom] baseline=${baselineSize}, replaced=${replaced}, removed=${removed}, remaining=${pending}`,
);
if (strict) console.log(`[cleanroom] 台账与 ${baseline.slice(0, 12)} 的 ${inherited.length} 个在仓继承文件逐条对齐`);
console.log(
  `[cleanroom] phases: ${[...PHASES]
    .map((phase) => `${phase}=${entries.filter((entry) => entry.phase === phase).length}`)
    .join(", ")}`,
);
