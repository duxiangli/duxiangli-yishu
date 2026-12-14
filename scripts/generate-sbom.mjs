/**
 * Zero-dependency CycloneDX 1.5 SBOM generator reading package.json + package-lock.json.
 * Usage: node scripts/generate-sbom.mjs [--out dist/sbom.cdx.json]
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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

function parseLicenses(license) {
  if (typeof license === "string" && license.trim()) {
    return [{ license: { id: license.trim() } }];
  }
  if (Array.isArray(license)) {
    const ids = license
      .map((item) => (typeof item === "string" ? item : item?.type))
      .filter((item) => typeof item === "string" && item.trim());
    if (ids.length) return ids.map((id) => ({ license: { id: id.trim() } }));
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

const { outPath } = parseArgs(process.argv.slice(2));
const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const lock = JSON.parse(await readFile(path.join(root, "package-lock.json"), "utf8"));
const packages = lock.packages && typeof lock.packages === "object" ? lock.packages : {};

const rootName = pkg.name || lock.name || "yishu";
const rootVersion = pkg.version || lock.version || "0.0.0";
const rootRef = buildPurl(rootName, rootVersion);

const keyToRef = new Map();
keyToRef.set("", rootRef);
const byRef = new Map();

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
  const hashes = parseIntegrityHashes(entry.integrity);
  const licenses = parseLicenses(entry.license);

  const existing = byRef.get(bomRef);
  if (existing) {
    if (existing.scope !== "required" && scope === "required") existing.scope = "required";
    continue;
  }

  const component = {
    type: "library",
    "bom-ref": bomRef,
    name,
    version,
    purl: bomRef,
    scope,
  };
  if (hashes.length) component.hashes = hashes;
  if (licenses) component.licenses = licenses;
  byRef.set(bomRef, component);
}

const depMap = new Map();
for (const [lockKey, entry] of Object.entries(packages)) {
  const fromRef = keyToRef.get(lockKey);
  if (!fromRef || !entry || typeof entry !== "object") continue;
  const depNames = new Set([
    ...Object.keys(entry.dependencies ?? {}),
    ...Object.keys(entry.optionalDependencies ?? {}),
    ...(lockKey === "" ? Object.keys(entry.devDependencies ?? {}) : []),
  ]);
  if (!depMap.has(fromRef)) depMap.set(fromRef, new Set());
  const targetSet = depMap.get(fromRef);
  for (const depName of depNames) {
    const resolvedKey = resolveDepKey(lockKey, depName, packages);
    const targetRef = resolvedKey ? keyToRef.get(resolvedKey) : null;
    if (targetRef) targetSet.add(targetRef);
  }
}

const rootLicenses = parseLicenses(pkg.license);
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
console.log(`[yishu] sbom ok (${bom.components.length} components -> ${relOut})`);
