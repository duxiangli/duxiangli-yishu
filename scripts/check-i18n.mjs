import fs from "node:fs";
import path from "node:path";

const projectRoot = process.cwd();
const dictionaryDir = path.join(projectRoot, "src/yanfield/lib/i18n/en");
const DICT_ENTRY = /^\s*"((?:[^"\\]|\\.)*)"\s*:/gm;
const CALL_LITERAL = /\b(?:tr|t)\(\s*"((?:[^"\\]|\\.)*)"/g;
const SOURCE_EXT = /\.(ts|tsx)$/;
const CJK_RANGE = /[\u3400-\u9fff]/;

const flags = new Set(process.argv.slice(2));
const wantJson = flags.has("--json");
const wantUnusedList = flags.has("--report-unused");

function decodeLiteral(raw) {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return null;
  }
}

/* 1. 收集英词典键（记录所属文件、文件内重复） */
const dictionaryKeys = new Map();
const duplicateKeys = [];
for (const fileName of fs.readdirSync(dictionaryDir)) {
  if (!fileName.endsWith(".ts")) continue;
  const content = fs.readFileSync(path.join(dictionaryDir, fileName), "utf8");
  const seenInFile = new Set();
  for (const match of content.matchAll(DICT_ENTRY)) {
    const key = decodeLiteral(match[1]);
    if (key === null) continue;
    if (seenInFile.has(key)) duplicateKeys.push(`${fileName}: ${key}`);
    seenInFile.add(key);
    if (!dictionaryKeys.has(key)) dictionaryKeys.set(key, fileName);
  }
}

/* 2. 扫描源码里 t("中文键") / tr("中文键") 的调用点 */
const scanRoots = ["src/yanfield/components", "src/yanfield/app", "client", "src/yanfield/lib"];
const sourceFiles = [];
function collectSources(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectSources(full);
    else if (SOURCE_EXT.test(entry.name)) sourceFiles.push(full);
  }
}
scanRoots.forEach((relative) => collectSources(path.join(projectRoot, relative)));

const usages = new Map();
for (const file of sourceFiles) {
  if (file.includes(`${path.sep}i18n${path.sep}`)) continue;
  const lines = fs.readFileSync(file, "utf8").split("\n");
  lines.forEach((line, index) => {
    for (const match of line.matchAll(CALL_LITERAL)) {
      const key = decodeLiteral(match[1]);
      if (!key || !CJK_RANGE.test(key)) continue;
      const locations = usages.get(key) ?? [];
      locations.push(`${path.relative(projectRoot, file)}:${index + 1}`);
      usages.set(key, locations);
    }
  });
}

/* 3. 统计缺失与未用 */
const missingEntries = [...usages].filter(([key]) => !dictionaryKeys.has(key));
const unusedKeys = [...dictionaryKeys].filter(([key]) => !usages.has(key));
const unusedGrouped = new Map();
for (const [key, fileName] of unusedKeys) {
  const group = unusedGrouped.get(fileName) ?? [];
  group.push(key);
  unusedGrouped.set(fileName, group);
}
const unusedByFile = Object.fromEntries(
  [...unusedGrouped.entries()].sort(([a], [b]) => a.localeCompare(b)),
);

if (wantJson) {
  console.log(JSON.stringify({
    dictKeys: dictionaryKeys.size,
    usedKeys: usages.size,
    unusedCount: unusedKeys.length,
    missing: missingEntries.map(([key, locations]) => ({ key, locations })),
    duplicates: duplicateKeys,
    unusedByFile,
  }, null, 2));
} else {
  console.log(`dict keys: ${dictionaryKeys.size}, used CJK keys: ${usages.size}, unused: ${unusedKeys.length}, missing: ${missingEntries.length}`);
  for (const [key, locations] of missingEntries) {
    console.log(`MISSING ${JSON.stringify(key)}  <- ${locations.slice(0, 3).join(", ")}`);
  }
  if (duplicateKeys.length > 0) {
    console.error(`duplicate dictionary keys: ${duplicateKeys.length}`);
    for (const duplicate of duplicateKeys) console.error(`DUPLICATE ${duplicate}`);
  }
  if (wantUnusedList) {
    console.log("Note: dynamically constructed keys (e.g. server ApiError strings or config labels) may appear as statically unused.");
    for (const [fileName, list] of [...unusedGrouped.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      console.log(`UNUSED [${fileName}] (${list.length})`);
      for (const key of list) console.log(`  - ${JSON.stringify(key)}`);
    }
  }
}

if (missingEntries.length > 0 || duplicateKeys.length > 0) process.exit(1);
