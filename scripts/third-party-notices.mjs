/**
 * 随包第三方开源许可通知生成器（零依赖）。
 *
 * 输入为 esbuild 的真实 metafile：只统计「真正进入产物」且位于 node_modules 的组件
 * （bytesInOutput > 0），读取每个包自带的 LICENSE / LICENSE.md / LICENSE.txt / NOTICE* 全文，
 * 在构建目录写出：
 *   1. THIRD_PARTY_NOTICES.txt —— 组件清单 + CHIME 声明 + 逐包版权/许可全文
 *   2. bundle-manifest.json    —— 供 SBOM 生成器标记 required 组件（不写外链 URL，避免触发离线门禁）
 */
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const CHIME_REPO = "https://github.com/yuboxie/chime";
const CHIME_TITLE = "CHIME 中文热梗词典（离线索引 chime-clean.json）";

const CHIME_LICENSE_TEXT = `MIT License

Copyright (c) yuboxie/chime contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const CHIME_NOTICE = `${CHIME_TITLE}
Repository: ${CHIME_REPO}
License: MIT License (full text below)
Bundled data: 全部 1,458 条词条均保留 profanity / offense 敏感标记（176 条敏感词条，运行时按用户设置过滤后展示 1,282 条），
仅作为只读离线索引；来源数据与清洗逻辑见 scripts/build-chime-dict.mjs。`;

const LICENSE_FILE = /^(?:licen[cs]e|copying|notice)(?:$|[._-])/i;

function normalizePath(value) {
  return value.split(path.sep).join("/");
}

function isThirdPartyInput(cwd, inputPath) {
  const absolute = path.isAbsolute(inputPath) ? inputPath : path.resolve(cwd, inputPath);
  return normalizePath(absolute).includes("/node_modules/");
}

async function readPackageAt(dir) {
  const pkgPath = path.join(dir, "package.json");
  try {
    const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
    if (typeof pkg.name === "string" && pkg.name && typeof pkg.version === "string" && pkg.version) {
      return { dir, pkg };
    }
  } catch {
    /* keep walking */
  }
  return null;
}

async function locatePackage(cwd, inputPath) {
  let dir = path.dirname(path.isAbsolute(inputPath) ? inputPath : path.resolve(cwd, inputPath));
  let guard = 0;
  while (guard < 12) {
    guard += 1;
    if (!normalizePath(dir).includes("/node_modules/")) return null;
    const found = await readPackageAt(dir);
    if (found) return found;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function authorLabel(pkg) {
  const raw = pkg?.author;
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (raw && typeof raw === "object" && typeof raw.name === "string" && raw.name.trim()) return raw.name.trim();
  return "";
}

function licenseLabel(pkg) {
  const raw = pkg?.license;
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (raw && typeof raw === "object" && typeof raw.type === "string") return raw.type;
  if (Array.isArray(raw)) {
    const joined = raw
      .map((item) => (typeof item === "string" ? item : item?.type))
      .filter(Boolean)
      .join(" OR ");
    if (joined) return joined;
  }
  return "UNKNOWN";
}

async function readLicenseTexts(pkgDir, pkg) {
  let names = [];
  try {
    names = await readdir(pkgDir);
  } catch {
    return [];
  }
  const picked = names.filter((name) => LICENSE_FILE.test(name)).sort();
  const texts = [];
  for (const name of picked) {
    try {
      const body = await readFile(path.join(pkgDir, name), "utf8");
      if (body.trim()) texts.push({ name, body });
    } catch {
      /* ignore unreadable files */
    }
  }
  if (texts.length === 0) {
    const author = authorLabel(pkg);
    const fallbackLines = [
      `package: ${pkg.name}@${pkg.version}`,
      `license field: ${licenseLabel(pkg)}`,
      ...(author ? [`author: ${author}`] : []),
      "(no dedicated license file was published in this package)",
    ];
    texts.push({ name: "package.json", body: fallbackLines.join("\n") });
  }
  return texts;
}

function collectFromMetafiles(metafiles, cwd) {
  const found = new Map();
  for (const metafile of metafiles) {
    if (!metafile || typeof metafile !== "object") continue;
    for (const output of Object.values(metafile.outputs ?? {})) {
      const inputs = output && typeof output === "object" ? output.inputs : null;
      if (!inputs || typeof inputs !== "object") continue;
      for (const [inputPath, info] of Object.entries(inputs)) {
        const bytes = Number(info?.bytesInOutput ?? 0);
        if (!(bytes > 0)) continue;
        if (!isThirdPartyInput(cwd, inputPath)) continue;
        const absolute = path.isAbsolute(inputPath) ? inputPath : path.resolve(cwd, inputPath);
        const entry = found.get(absolute) ?? { bytes: 0 };
        entry.bytes += bytes;
        found.set(absolute, entry);
      }
    }
  }
  return found;
}

async function resolvePackagesFromManifest(manifestPath, extraRoots) {
  const packages = [];
  if (!manifestPath || !existsSync(manifestPath)) return packages;
  try {
    const data = JSON.parse(await readFile(manifestPath, "utf8"));
    for (const item of data?.packages ?? []) {
      if (!item || typeof item.name !== "string" || typeof item.version !== "string") continue;
      const segments = item.name.split("/");
      let located = null;
      for (const base of extraRoots) {
        const dir = path.join(base, "node_modules", ...segments);
        const found = await readPackageAt(dir);
        if (found) {
          located = found;
          break;
        }
      }
      packages.push({
        name: item.name,
        version: item.version,
        license: item.license ?? (located ? licenseLabel(located.pkg) : "UNKNOWN"),
        author: located ? authorLabel(located.pkg) : "",
        bytes: Number(item.bytes ?? 0),
        dir: located?.dir ?? null,
      });
    }
  } catch {
    /* ignore malformed manifest */
  }
  return packages;
}

/**
 * 生成 THIRD_PARTY_NOTICES.txt 与 bundle-manifest.json。
 * @param {object} options
 * @param {string} options.target      构建目标名（standalone / desktop / mobile）
 * @param {string} options.outDir      产物输出目录
 * @param {object[]} [options.metafiles] esbuild metafile 列表
 * @param {string} [options.cwd]       esbuild 运行目录（用于解析相对路径）
 * @param {string[]} [options.manifestPaths] 需要合并的其他目标 bundle-manifest.json
 * @param {string[]} [options.packageRoots] 合并其他清单时用于定位 node_modules 的根目录
 */
export async function emitThirdPartyNotices(options) {
  const { target, outDir } = options;
  const cwd = options.cwd ?? process.cwd();
  const metafiles = options.metafiles ?? [];
  const packageRoots = options.packageRoots ?? [cwd, path.resolve(outDir, "..", "..")];
  const files = collectFromMetafiles(metafiles, cwd);
  const merged = new Map();

  for (const [absolute, info] of files) {
    const located = await locatePackage(cwd, absolute);
    if (!located) continue;
    const { pkg, dir } = located;
    const key = `${pkg.name}@${pkg.version}`;
    const author = authorLabel(pkg);
    const current = merged.get(key) ?? { name: pkg.name, version: pkg.version, license: licenseLabel(pkg), author, bytes: 0, dir };
    if (!current.author && author) current.author = author;
    current.bytes += info.bytes;
    merged.set(key, current);
  }

  for (const manifestPath of options.manifestPaths ?? []) {
    for (const extra of await resolvePackagesFromManifest(manifestPath, packageRoots)) {
      const key = `${extra.name}@${extra.version}`;
      const current = merged.get(key);
      if (current) {
        current.bytes = Math.max(current.bytes, extra.bytes);
        if (current.license === "UNKNOWN" && extra.license) current.license = extra.license;
        if (!current.author && extra.author) current.author = extra.author;
        if (!current.dir && extra.dir) current.dir = extra.dir;
      } else {
        merged.set(key, extra);
      }
    }
  }

  const packages = [...merged.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  const generatedAt = new Date().toISOString();
  const lines = [
    `THIRD-PARTY NOTICES — 易书 Yishu (target: ${target})`,
    `Generated at: ${generatedAt}`,
    "",
    `本分发产物共打包 ${packages.length} 个第三方 npm 组件。各组件的版权与许可条款如下，均以其随附的许可全文为准。`,
    "",
    "===== Bundled npm packages =====",
    ...packages.map((item) => `- ${item.name}@${item.version} — ${item.license} — ${item.bytes} bytes`),
    "",
    "===== Additional bundled data sources =====",
    CHIME_NOTICE,
    "",
    "===== License texts =====",
  ];

  for (const item of packages) {
    const located = item.dir
      ? { dir: item.dir, pkg: { name: item.name, version: item.version, license: item.license, author: item.author } }
      : await locateByName(packageRoots, item.name);
    const texts = located ? await readLicenseTexts(located.dir, located.pkg) : [];
    if (texts.length === 0) {
      texts.push({ name: "package.json", body: `package: ${item.name}@${item.version}\nlicense field: ${item.license}` });
    }
    lines.push("", "================================================================");
    lines.push(`${item.name}@${item.version} — ${item.license}`);
    lines.push("================================================================");
    for (const entry of texts) {
      lines.push(`--- ${entry.name} ---`);
      lines.push(entry.body.trimEnd());
    }
  }

  lines.push("", "================================================================");
  lines.push(CHIME_TITLE);
  lines.push("================================================================");
  lines.push(`Repository: ${CHIME_REPO}`);
  lines.push(CHIME_LICENSE_TEXT);

  await writeFile(path.join(outDir, "THIRD_PARTY_NOTICES.txt"), `${lines.join("\n")}\n`, "utf8");
  await writeFile(
    path.join(outDir, "bundle-manifest.json"),
    `${JSON.stringify({
      target,
      generatedAt,
      packages: packages.map((item) => ({
        name: item.name,
        version: item.version,
        license: item.license,
        bytes: item.bytes,
      })),
    }, null, 2)}\n`,
    "utf8",
  );
  return { target, outDir, packageCount: packages.length };
}

async function locateByName(packageRoots, name) {
  const segments = name.split("/");
  for (const base of packageRoots) {
    const dir = path.join(base, "node_modules", ...segments);
    const found = await readPackageAt(dir);
    if (found) return found;
  }
  return null;
}
