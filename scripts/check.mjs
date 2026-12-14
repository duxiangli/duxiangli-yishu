import { readFile, readdir, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const failures = []

function fail(message) {
  failures.push(message)
}

async function requireNonEmpty(file, minSize = 32) {
  try {
    const info = await stat(path.join(root, file))
    if (info.size < minSize) fail(`${file} 太小`)
  } catch {
    fail(`缺少 ${file}`)
  }
}

// 1. package.json 可解析且含 name / version / scripts。
let manifest = null
try {
  manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"))
} catch {
  fail("package.json 无法解析")
}
if (manifest) {
  if (typeof manifest.name !== "string" || !manifest.name) fail("package.json 缺少 name")
  if (typeof manifest.version !== "string" || !manifest.version) fail("package.json 缺少 version")
  if (!manifest.scripts || typeof manifest.scripts !== "object") fail("package.json 缺少 scripts")
}

// 2. 上游许可必须完整保留 Required Notice。
try {
  const license = await readFile(path.join(root, "LICENSE"), "utf8")
  if (!license.includes("Required Notice: Copyright ZzimaR")) {
    fail("LICENSE 必须保留 Required Notice: Copyright ZzimaR")
  }
} catch {
  fail("缺少 LICENSE")
}

// 3. 图标与品牌资源。
for (const file of ["icon.svg", "assets/brand/icon-512.png", "assets/brand/manifest.webmanifest"]) {
  await requireNonEmpty(file)
}
try {
  const brand = (await readdir(path.join(root, "assets", "brand"))).filter((file) => !file.startsWith("."))
  if (brand.length === 0) fail("assets/brand/ 不能为空")
} catch {
  fail("缺少 assets/brand/")
}

// 4. 英文词典：至少 10 个模块且无重复键。
const enDir = path.join(root, "src/yanfield/lib/i18n/en")
try {
  const modules = (await readdir(enDir)).filter((file) => file.endsWith(".ts"))
  if (modules.length < 10) fail("en/ 字典模块不完整")
  for (const file of modules) {
    const source = await readFile(path.join(enDir, file), "utf8")
    const seen = new Set()
    for (const match of source.matchAll(/^\s*"((?:[^"\\]|\\.)*)"\s*:/gm)) {
      if (seen.has(match[1])) fail(`en/${file} 有重复键 ${match[1]}`)
      seen.add(match[1])
    }
  }
} catch {
  fail("缺少 src/yanfield/lib/i18n/en/")
}

// 5. 本地服务产物。
for (const file of ["dist/standalone/server.mjs", "dist/standalone/app.js"]) {
  await requireNonEmpty(file)
}

if (failures.length) {
  console.error(failures.map((item) => `- ${item}`).join("\n"))
  process.exit(1)
}
console.log("[yishu] check ok")
