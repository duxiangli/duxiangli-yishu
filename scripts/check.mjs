import { readFile, readdir, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const problems = []
const record = (message) => problems.push(message)
const at = (relative) => path.join(root, relative)

async function checkManifest() {
  let manifest
  try { manifest = JSON.parse(await readFile(at("package.json"), "utf8")) } catch { record("根 package.json 不是合法 JSON"); return }
  if (typeof manifest.name !== "string" || !manifest.name) record("根 package.json 缺少 name 字段")
  if (typeof manifest.version !== "string" || !manifest.version) record("根 package.json 缺少 version 字段")
  if (!manifest.scripts || typeof manifest.scripts !== "object") record("根 package.json 缺少 scripts 字段")
}

async function checkLicense() {
  // 独立商业版许可硬门禁：LICENSE 必须为 duxiangli 专有商业版权声明，不得回退到旧协议
  try {
    const text = await readFile(path.join(root, "LICENSE"), "utf8")
    if (!text.includes("Copyright (c) 2026 duxiangli")) record("LICENSE 必须声明 Copyright (c) 2026 duxiangli")
    if (!text.includes("All Rights Reserved")) record("LICENSE 必须声明 All Rights Reserved")
    if (new RegExp("Poly" + "Form", "i").test(text)) record("LICENSE 不得包含旧非商用协议条款")
    if (new RegExp("Zzima" + "R", "i").test(text)) record("LICENSE 不得包含旧上游品牌")
  } catch { record("缺少 LICENSE") }
}

async function checkBrandAssets() {
  for (const rel of ["icon.svg", "assets/brand/icon-512.png", "assets/brand/manifest.webmanifest"]) {
    try {
      const info = await stat(at(rel))
      if (info.size < 32) record(`${rel} 内容过小`)
    } catch { record(`缺少 ${rel}`) }
  }
  try {
    const names = await readdir(at("assets/brand"))
    if (!names.some((name) => !name.startsWith("."))) record("assets/brand/ 目录为空")
  } catch { record("缺少 assets/brand/ 目录") }
}

async function checkDictionaries() {
  // 英文词典至少 10 个模块，且同一文件内不得出现重复键
  const dir = at("src/yanfield/lib/i18n/en")
  const keyPattern = /^\s*"((?:[^"\\]|\\.)*)"\s*:/gm
  let modules
  try { modules = (await readdir(dir)).filter((name) => name.endsWith(".ts")) } catch { record("缺少 src/yanfield/lib/i18n/en/"); return }
  if (modules.length < 10) record("en/ 字典模块数量不足 10 个")
  for (const name of modules) {
    const source = await readFile(path.join(dir, name), "utf8")
    const seen = new Set()
    for (const match of source.matchAll(keyPattern)) {
      if (seen.has(match[1])) record(`en/${name} 出现重复键 ${match[1]}`)
      seen.add(match[1])
    }
  }
}

async function checkArtifacts() {
  for (const rel of ["dist/standalone/server.mjs", "dist/standalone/app.js"]) {
    try {
      const info = await stat(at(rel))
      if (info.size < 32) record(`${rel} 内容过小`)
    } catch { record(`缺少 ${rel}`) }
  }
  // 随包第三方开源许可通知硬门禁：缺失 React 许可全文或 Meta Platforms 版权声明即失败
  const noticeRel = "dist/standalone/THIRD_PARTY_NOTICES.txt"
  try {
    const notice = await readFile(at(noticeRel), "utf8")
    if (!notice.trim()) record(`${noticeRel} 为空`)
    if (!notice.includes("Permission is hereby granted, free of charge")) record(`${noticeRel} 缺少 MIT 许可全文`)
    if (!notice.includes("Meta Platforms")) record(`${noticeRel} 缺少 React 的 Meta Platforms 版权声明`)
  } catch { record(`缺少 ${noticeRel}`) }
}

await checkManifest()
await checkLicense()
await checkBrandAssets()
await checkDictionaries()
await checkArtifacts()

if (problems.length > 0) {
  console.error(problems.map((item) => `- ${item}`).join("\n"))
  process.exit(1)
}
console.log("[yishu] check ok")
