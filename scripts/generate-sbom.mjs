/**
 * Zero-dependency CycloneDX 1.5 SBOM generator.
 *
 * 数据源：
 *  - package.json + package-lock.json（主仓）
 *  - mobile/package-lock.json（移动端，存在时合并）
 *  - dist/standalone/bundle-manifest.json、dist/desktop/bundle-manifest.json、mobile/www/bundle-manifest.json
 *    （真实进入分发产物的第三方包一律标为 scope=required，绝不误标 excluded）
 *
 * 用法：node scripts/generate-sbom.mjs [--out dist/sbom.cdx.json]
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROPRIETARY_LICENSE_NAME = "Proprietary - Copyright (c) 2026 duxiangli. All Rights Reserved.";
/** 随桌面安装包真实分发的外部运行时（devDependencies 但由 electron-builder 打入安装包），SBOM 必须标为 required。 */
const SHIPPED_EXTERNAL_RUNTIMES = new Set(["electron"]);
const BUNDLE_MANIFESTS = [
  "dist/standalone/bundle-manifest.json",
  "dist/desktop/bundle-manifest.json",
  "mobile/www/bundle-manifest.json",
];

function parseArgs(argv) {
  let outPath = path.join(root, "dist", "sbom.cdx.json");
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out" && argv[i + 1]) {
      outPath = path.resolve(root, argv[++i]);
    } else if (arg.startsWith("--out=")) {
      outPath = path.resolve(root, arg.slice("--out=".length));
    }
  }
  return { outPath };
}

function packageNameFromLockKey(lockKey, entry) {
  if (typeof entry?.name === "string" && entry.name) return entry.name;
  const marker = "node_modules/";
  const idx = lockKey.lastIndexOf(marker);
  return idx >= 0 ? lockKey.slice(idx + marker.length) : lockKey;
}

function buildPurl(name, version) {
  if (name.startsWith("@")) {
    const slash = name.indexOf("/");
    if (slash > 0) {
      const scope = encodeURIComponent(name.slice(0, slash));
      const pkg = encodeURIComponent(name.slice(slash + 1));
      return `pkg:npm/${scope}/${pkg}@${encodeURIComponent(version)}`;
    }
  }
  return `pkg:npm/${encodeURIComponent(name)}@${encodeURIComponent(version)}`;
}

function parseIntegrityHashes(integrity) {
  if (typeof integrity !== "string" || !integrity.trim()) return [];
  const hashes = [];
  for (const token of integrity.trim().split(/\s+/)) {
    const dash = token.indexOf("-");
    if (dash <= 0) continue;
    const prefix = token.slice(0, dash).toLowerCase();
    const digestB64 = token.slice(dash + 1);
    const alg = prefix === "sha512"
      ? "SHA-512"
      : prefix === "sha256"
        ? "SHA-256"
        : prefix === "sha384"
          ? "SHA-384"
          : prefix === "sha1"
            ? "SHA-1"
            : null;
    if (!alg || !digestB64) continue;
    const hex = Buffer.from(digestB64, "base64").toString("hex");
    if (hex) hashes.push({ alg, content: hex });
  }
  return hashes;
}

function licenseRaw(value) {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object" && !Array.isArray(value) && typeof value.type === "string") {
    return value.type.trim();
  }
  return "";
}

function licenseEntryFromString(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed === "UNLICENSED") return { license: { name: PROPRIETARY_LICENSE_NAME } };
  if (/\s(?:OR|AND|WITH)\s|[()]/.test(trimmed)) return { expression: trimmed };
  return { license: { id: trimmed } };
}

function parseLicenses(license, options = {}) {
  const { isRoot = false } = options;
  if (typeof license === "string" && license.trim()) {
    const raw = license.trim();
    if (isRoot && raw === "UNLICENSED") return [{ license: { name: PROPRIETARY_LICENSE_NAME } }];
    const entry = licenseEntryFromString(raw);
    return entry ? [entry] : undefined;
  }
  if (Array.isArray(license)) {
    const entries = [];
    for (const item of license) {
      const raw = licenseRaw(item);
      const entry = raw ? licenseEntryFromString(raw) : null;
      if (entry) entries.push(entry);
    }
    return entries.length ? entries : undefined;
  }
  return undefined;
}

function resolveDepKey(fromKey, depName, packages) {
  let cursor = fromKey;
  while (true) {
    const candidate = cursor ? `${cursor}/node_modules/${depName}` : `node_modules/${depName}`;
    if (packages[candidate]) return candidate;
    if (!cursor) return null;
    const prev = cursor.lastIndexOf("/node_modules/");
    cursor = prev >= 0 ? cursor.slice(0, prev) : "";
  }
}

async function readJsonIfExists(relPath) {
  const absolute = path.join(root, relPath);
  if (!existsSync(absolute)) return null;
  try {
    return JSON.parse(await readFile(absolute, "utf8"));
  } catch {
    return null;
  }
}

const { outPath } = parseArgs(process.argv.slice(2));
const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const mainLock = JSON.parse(await readFile(path.join(root, "package-lock.json"), "utf8"));
const mobileLock = await readJsonIfExists("mobile/package-lock.json");

const rootName = pkg.name || mainLock.name || "yishu";
const rootVersion = pkg.version || mainLock.version || "0.0.0";
const rootRef = buildPurl(rootName, rootVersion);

/* 真实进入分发产物的组件：用于强制 scope=required 并补全上游依赖标记 */
const bundled = new Map();
for (const rel of BUNDLE_MANIFESTS) {
  const manifest = await readJsonIfExists(rel);
  for (const item of manifest?.packages ?? []) {
    if (!item || typeof item.name !== "string" || typeof item.version !== "string") continue;
    const ref = buildPurl(item.name, item.version);
    const current = bundled.get(ref) ?? { name: item.name, version: item.version, bytes: 0, license: "", targets: [] };
    current.bytes = Math.max(current.bytes, Number(item.bytes ?? 0));
    if (!current.license && typeof item.license === "string") current.license = item.license;
    current.targets.push(manifest.target ?? rel);
    bundled.set(ref, current);
  }
}

const byRef = new Map();
const depMap = new Map();
const rootDeps = new Set();

function upgradeScope(component, scope) {
  if (scope === "required") component.scope = "required";
  else if (component.scope !== "required" && scope === "optional") component.scope = "optional";
}

function isShippedExternalRuntime(name, version) {
  if (!SHIPPED_EXTERNAL_RUNTIMES.has(name)) return false;
  const rootEntry = mainLock?.packages?.[""] ?? {};
  const declared = rootEntry.dependencies?.[name] ?? rootEntry.devDependencies?.[name] ?? rootEntry.optionalDependencies?.[name];
  if (!declared) return false;
  const installed = mainLock?.packages?.[`node_modules/${name}`];
  return Boolean(installed && installed.version === version);
}

function addComponent({ name, version, scope, hashes, licenses }) {
  if (!name || !version) return;
  const bomRef = buildPurl(name, version);
  const forcedRequired = bundled.has(bomRef) || isShippedExternalRuntime(name, version);
  const finalScope = forcedRequired ? "required" : scope;
  const existing = byRef.get(bomRef);
  if (existing) {
    upgradeScope(existing, finalScope);
    if (!existing.hashes && hashes?.length) existing.hashes = hashes;
    if (!existing.licenses && licenses?.length) existing.licenses = licenses;
    return;
  }
  const component = {
    type: "library",
    "bom-ref": bomRef,
    name,
    version,
    purl: bomRef,
    scope: finalScope,
  };
  if (hashes?.length) component.hashes = hashes;
  if (licenses?.length) component.licenses = licenses;
  byRef.set(bomRef, component);
}

function ingestLock(lock, { isMobile = false } = {}) {
  const packages = lock && typeof lock.packages === "object" && lock.packages ? lock.packages : {};
  const keyToRef = new Map();
  keyToRef.set("", rootRef);

  for (const [lockKey, entry] of Object.entries(packages)) {
    if (!lockKey || !entry || typeof entry !== "object") continue;
    const name = packageNameFromLockKey(lockKey, entry);
    const version = typeof entry.version === "string" ? entry.version : "";
    if (!name || !version) continue;
    const bomRef = buildPurl(name, version);
    keyToRef.set(lockKey, bomRef);
    const scope = entry.optional
      ? "optional"
      : entry.dev && !entry.devOptional
        ? "excluded"
        : "required";
    addComponent({
      name,
      version,
      scope,
      hashes: parseIntegrityHashes(entry.integrity),
      licenses: parseLicenses(entry.license),
    });
  }

  for (const [lockKey, entry] of Object.entries(packages)) {
    if (!entry || typeof entry !== "object") continue;
    const fromRef = keyToRef.get(lockKey);
    if (!fromRef) continue;
    const depNames = new Set([
      ...Object.keys(entry.dependencies ?? {}),
      ...Object.keys(entry.optionalDependencies ?? {}),
      ...(lockKey === "" ? Object.keys(entry.devDependencies ?? {}) : []),
    ]);
    if (lockKey === "" && isMobile) {
      // 移动端根依赖直接挂到主仓根组件，避免出现第二个孤儿根节点
      for (const depName of Object.keys(entry.dependencies ?? {})) {
        const resolvedKey = resolveDepKey("", depName, packages);
        const targetRef = resolvedKey ? keyToRef.get(resolvedKey) : null;
        if (targetRef) rootDeps.add(targetRef);
      }
      continue;
    }
    if (!depMap.has(fromRef)) depMap.set(fromRef, new Set());
    const targetSet = depMap.get(fromRef);
    for (const depName of depNames) {
      const resolvedKey = resolveDepKey(lockKey, depName, packages);
      const targetRef = resolvedKey ? keyToRef.get(resolvedKey) : null;
      if (targetRef) targetSet.add(targetRef);
    }
  }
}

ingestLock(mainLock);
if (mobileLock) ingestLock(mobileLock, { isMobile: true });

/* 兜底：仅在 bundle-manifest 出现、锁文件缺失的组件也必须进入 SBOM 且为 required */
for (const [bomRef, item] of bundled) {
  const existing = byRef.get(bomRef);
  if (existing) {
    upgradeScope(existing, "required");
    continue;
  }
  let licenseRawValue = item.license;
  for (const lock of [mainLock, mobileLock]) {
    for (const [lockKey, entry] of Object.entries(lock?.packages ?? {})) {
      if (!lockKey || !entry || typeof entry !== "object") continue;
      if (packageNameFromLockKey(lockKey, entry) !== item.name || entry.version !== item.version) continue;
      if (typeof entry.license === "string") licenseRawValue = entry.license;
    }
  }
  addComponent({
    name: item.name,
    version: item.version,
    scope: "required",
    hashes: [],
    licenses: parseLicenses(licenseRawValue),
  });
}

const rootLicenses = parseLicenses(pkg.license, { isRoot: true });
if (rootDeps.size > 0) {
  const existing = depMap.get(rootRef) ?? new Set();
  for (const ref of rootDeps) existing.add(ref);
  depMap.set(rootRef, existing);
}

const bom = {
  bomFormat: "CycloneDX",
  specVersion: "1.5",
  serialNumber: `urn:uuid:${randomUUID()}`,
  version: 1,
  metadata: {
    timestamp: new Date().toISOString(),
    tools: [
      {
        vendor: "yishu",
        name: "scripts/generate-sbom.mjs",
        version: rootVersion,
      },
    ],
    component: {
      type: "application",
      "bom-ref": rootRef,
      name: rootName,
      version: rootVersion,
      purl: rootRef,
      ...(rootLicenses ? { licenses: rootLicenses } : {}),
    },
  },
  components: [...byRef.values()].sort((a, b) => a["bom-ref"].localeCompare(b["bom-ref"])),
  dependencies: [...depMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([ref, deps]) => ({
      ref,
      ...(deps.size ? { dependsOn: [...deps].sort() } : {}),
    })),
};

await mkdir(path.dirname(outPath), { recursive: true });
await writeFile(outPath, `${JSON.stringify(bom, null, 2)}\n`, "utf8");
const relOut = path.relative(root, outPath).replaceAll("\\", "/");
const required = bom.components.filter((item) => item.scope === "required").length;
console.log(`[yishu] sbom ok (${bom.components.length} components, ${required} required, bundled manifests ${bundled.size} -> ${relOut})`);
