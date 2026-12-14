import { existsSync, statSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const yanfieldRoot = path.join(root, "src", "yanfield");
const exts = [".ts", ".tsx", ".mjs", ".js"];

async function walk(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, acc);
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) acc.push(full);
  }
  return acc;
}

function rel(file) {
  return path.relative(root, file).replaceAll("\\", "/");
}

function resolveImport(fromFile, spec) {
  if (spec.startsWith("node:") || (!spec.startsWith(".") && !spec.startsWith("@/"))) return null;
  if (spec === "@/package.json") return null;
  const base = spec.startsWith("@/")
    ? path.join(yanfieldRoot, spec.slice(2))
    : path.resolve(path.dirname(fromFile), spec);
  const candidates = [
    base,
    ...exts.map((ext) => base + ext),
    ...exts.map((ext) => path.join(base, `index${ext}`)),
  ];
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? null;
}

function extractImports(source) {
  const specs = [];
  // Ignore single-line and block comments so JSDoc examples don't false-positive.
  const stripped = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  for (const match of stripped.matchAll(/^\s*(import|export)\s+([\s\S]*?)\s+from\s+["']([^"']+)["']/gm)) {
    const keyword = match[1];
    const clause = match[2].trim();
    if (/^type\b/.test(clause) && (keyword === "import" || keyword === "export")) continue;
    specs.push(match[3]);
  }
  for (const match of stripped.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) {
    specs.push(match[1]);
  }
  for (const match of stripped.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)(?!\s*\.)/g)) {
    specs.push(match[1]);
  }
  return specs;
}

const failures = [];
const allFiles = [
  ...(await walk(path.join(root, "client"))),
  ...(await walk(path.join(root, "standalone"))),
  ...(await walk(yanfieldRoot)),
];

const graph = new Map();
const rawImports = new Map();

for (const file of allFiles) {
  const source = await readFile(file, "utf8");
  const specs = extractImports(source);
  rawImports.set(file, specs);
  const deps = [];
  for (const spec of specs) {
    const resolved = resolveImport(file, spec);
    if (resolved) deps.push(resolved);
  }
  graph.set(file, deps);
}

// Rule 1: Client and UI components must never import server-only modules (direct or transitive from browser entries).
const FORBIDDEN_BROWSER_MODULES = new Set([
  "node:sqlite",
  "node:child_process",
  "node:fs",
  "node:fs/promises",
]);
const FORBIDDEN_BROWSER_FILES = new Set([
  path.join(yanfieldRoot, "lib", "db", "index.ts"),
  path.join(yanfieldRoot, "lib", "ai", "providers", "anthropic.ts"),
  path.join(yanfieldRoot, "lib", "ai", "providers", "gemini.ts"),
  path.join(yanfieldRoot, "lib", "ai", "providers", "ollama.ts"),
  path.join(yanfieldRoot, "lib", "ai", "providers", "openai-chat.ts"),
  path.join(yanfieldRoot, "lib", "ai", "providers", "openai-responses.ts"),
  path.join(yanfieldRoot, "lib", "ai", "providers", "router.ts"),
  path.join(yanfieldRoot, "lib", "ai", "providers", "security.ts"),
  path.join(yanfieldRoot, "lib", "ai", "providers", "store.ts"),
  path.join(yanfieldRoot, "lib", "ai", "providers", "tool-fallback.ts"),
  path.join(yanfieldRoot, "lib", "ai", "agent", "audit-preflight.ts"),
  path.join(yanfieldRoot, "lib", "ai", "agent", "v2", "registry.ts"),
  path.join(yanfieldRoot, "lib", "ai", "agent", "v2", "builtin-tools.ts"),
  path.join(yanfieldRoot, "lib", "ai", "agent", "v2", "context-compactor.ts"),
  path.join(yanfieldRoot, "lib", "ai", "agent", "v2", "playbook.ts"),
  path.join(yanfieldRoot, "lib", "ai", "agent", "v2", "repair.ts"),
  path.join(yanfieldRoot, "lib", "ai", "agent", "v2", "beat-composer.ts"),
  path.join(yanfieldRoot, "lib", "ai", "agent", "v2", "mcp-bridge.ts"),
  path.join(yanfieldRoot, "lib", "ai", "agent", "v2", "critic.ts"),
  path.join(yanfieldRoot, "lib", "ai", "agent", "v2", "loop.ts"),
  path.join(yanfieldRoot, "lib", "ai", "agent", "v2", "chief-editor.ts"),
  path.join(yanfieldRoot, "lib", "import", "zip-reader.ts"),
  path.join(yanfieldRoot, "lib", "import", "zip-ai-analyzer.ts"),
  path.join(yanfieldRoot, "lib", "import", "zip-apply.ts"),
  path.join(yanfieldRoot, "lib", "memory", "aliases.ts"),
  path.join(yanfieldRoot, "lib", "memory", "arc-compactor.ts"),
  path.join(yanfieldRoot, "lib", "memory", "conflicts.ts"),
  path.join(yanfieldRoot, "lib", "memory", "context-builder.ts"),
  path.join(yanfieldRoot, "lib", "memory", "db.ts"),
  path.join(yanfieldRoot, "lib", "memory", "disk-writer.ts"),
  path.join(yanfieldRoot, "lib", "memory", "extraction-guards.ts"),
  path.join(yanfieldRoot, "lib", "memory", "extractor.ts"),
  path.join(yanfieldRoot, "lib", "memory", "fs-safe.ts"),
  path.join(yanfieldRoot, "lib", "memory", "ledger.ts"),
  path.join(yanfieldRoot, "lib", "memory", "reconcile.ts"),
  path.join(yanfieldRoot, "lib", "memes", "adapters.ts"),
  path.join(yanfieldRoot, "lib", "memes", "live-sync.ts"),
  path.join(yanfieldRoot, "lib", "secrets", "store.ts"),
  path.join(yanfieldRoot, "lib", "mcp", "manager.ts"),
]);

function checkBrowserReachable(entryFile) {
  const visited = new Set();
  const stack = [[entryFile, [rel(entryFile)]]];
  while (stack.length) {
    const [current, trace] = stack.pop();
    if (visited.has(current)) continue;
    visited.add(current);
    for (const spec of rawImports.get(current) ?? []) {
      if (FORBIDDEN_BROWSER_MODULES.has(spec)) {
        failures.push(`Browser bundle reaches server module "${spec}" via ${trace.join(" -> ")}`);
      }
    }
    for (const dep of graph.get(current) ?? []) {
      if (FORBIDDEN_BROWSER_FILES.has(dep)) {
        failures.push(`Browser bundle reaches server file "${rel(dep)}" via ${trace.join(" -> ")}`);
      } else if (!visited.has(dep)) {
        stack.push([dep, [...trace, rel(dep)]]);
      }
    }
  }
}

for (const entry of [
  path.join(root, "standalone", "main.tsx"),
  path.join(root, "mobile", "src", "main.tsx"),
]) {
  if (existsSync(entry)) checkBrowserReachable(entry);
}

for (const file of allFiles) {
  const r = rel(file);
  if (r.startsWith("client/") || r.startsWith("src/yanfield/components/")) {
    for (const spec of rawImports.get(file) ?? []) {
      if (FORBIDDEN_BROWSER_MODULES.has(spec)) {
        failures.push(`UI/client file "${r}" directly imports server module "${spec}"`);
      }
    }
    for (const dep of graph.get(file) ?? []) {
      if (FORBIDDEN_BROWSER_FILES.has(dep)) {
        failures.push(`UI/client file "${r}" directly imports server file "${rel(dep)}"`);
      }
    }
  }
  // Rule 2: API routes should delegate SQL to repositories, not import node:sqlite directly.
  if (r.startsWith("src/yanfield/app/api/") && r.endsWith("/route.ts")) {
    for (const spec of rawImports.get(file) ?? []) {
      if (spec === "node:sqlite") {
        failures.push(`API route "${r}" imports "node:sqlite" directly (move SQL into lib/db or domain repo)`);
      }
    }
  }
}

// Rule 3: Detect file-level circular imports in src/yanfield/lib/.
const libPrefix = path.join(yanfieldRoot, "lib") + path.sep;
const libFiles = allFiles.filter((file) => file.startsWith(libPrefix));
const color = new Map(); // 0=unvisited, 1=visiting, 2=done
const cycleStack = [];
const cycles = new Set();

function dfs(node) {
  color.set(node, 1);
  cycleStack.push(node);
  for (const dep of graph.get(node) ?? []) {
    if (!dep.startsWith(libPrefix)) continue;
    const state = color.get(dep) ?? 0;
    if (state === 1) {
      const idx = cycleStack.indexOf(dep);
      const ring = [...cycleStack.slice(idx), dep].map(rel);
      cycles.add(ring.join(" -> "));
    } else if (state === 0) {
      dfs(dep);
    }
  }
  cycleStack.pop();
  color.set(node, 2);
}

for (const file of libFiles) {
  if ((color.get(file) ?? 0) === 0) dfs(file);
}

// Ratchet baseline: zero new circular imports allowed.
const KNOWN_CYCLES = new Set();

for (const cycle of cycles) {
  if (!KNOWN_CYCLES.has(cycle)) {
    failures.push(`Circular import in src/yanfield/lib: ${cycle}`);
  }
}

if (failures.length) {
  console.error(failures.map((item) => `- ${item}`).join("\n"));
  process.exit(1);
}
console.log(`[dsh-yanfield] arch check ok (${allFiles.length} files, ${cycles.size} known cycles)`);
