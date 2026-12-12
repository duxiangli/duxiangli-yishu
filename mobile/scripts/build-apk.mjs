/**
 * 一键构建安卓 Debug APK。
 *
 * 流程：环境自检 → 打包前端到 mobile/www → 修补安卓工程 → cap sync android → gradlew assembleDebug。
 * 缺 JDK / Android SDK / Gradle 时不报错退出，而是打印中文安装指引并跳过原生编译，
 * 前端构建与 Capacitor 同步照常完成。
 *
 * JDK / SDK 探测顺序：显式环境变量优先（JAVA_HOME / ANDROID_HOME / ANDROID_SDK_ROOT），
 * 其次回退到 Windows 上 Android Studio 的默认安装位置（自带 jbr 与 %LOCALAPPDATA%\Android\Sdk）。
 */
import { spawnSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const androidDir = path.join(mobileRoot, "android")
const isWindows = process.platform === "win32"
const javaExe = isWindows ? "java.exe" : "java"

/** 子进程环境：把探测到的 JDK / SDK 传给 gradle，不改动当前进程环境。 */
let childEnv = { ...process.env }

function sh(command, cwd) {
  console.log(`\n$ ${command}`)
  const result = spawnSync(command, { cwd, stdio: "inherit", shell: true, env: childEnv })
  return result.status === 0
}

/** JDK：JAVA_HOME → Android Studio 自带 jbr → PATH 上的 java。 */
function detectJava() {
  const candidates = []
  if (process.env.JAVA_HOME) candidates.push({ dir: process.env.JAVA_HOME, source: "JAVA_HOME" })
  if (isWindows) {
    const bases = [
      process.env.ProgramFiles,
      process.env.ProgramW6432,
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Programs") : "",
    ].filter(Boolean)
    for (const base of bases) {
      candidates.push({ dir: path.join(base, "Android", "Android Studio", "jbr"), source: "Android Studio 自带 JBR" })
    }
  }
  for (const candidate of candidates) {
    if (candidate.dir && existsSync(path.join(candidate.dir, "bin", javaExe))) return candidate
  }
  const onPath = spawnSync("java", ["-version"], { encoding: "utf8" })
  return onPath.status === 0 ? { dir: "", source: "PATH 上的 java" } : null
}

/** Android SDK：ANDROID_HOME → ANDROID_SDK_ROOT → Windows 默认目录。 */
function detectSdk() {
  const candidates = []
  if (process.env.ANDROID_HOME) candidates.push({ dir: process.env.ANDROID_HOME, source: "ANDROID_HOME" })
  if (process.env.ANDROID_SDK_ROOT) candidates.push({ dir: process.env.ANDROID_SDK_ROOT, source: "ANDROID_SDK_ROOT" })
  if (isWindows) {
    const localAppData = process.env.LOCALAPPDATA
    const userProfile = process.env.USERPROFILE
    if (localAppData) candidates.push({ dir: path.join(localAppData, "Android", "Sdk"), source: "%LOCALAPPDATA%\\Android\\Sdk" })
    if (userProfile) {
      candidates.push({
        dir: path.join(userProfile, "AppData", "Local", "Android", "Sdk"),
        source: "%USERPROFILE%\\AppData\\Local\\Android\\Sdk",
      })
    }
  }
  for (const candidate of candidates) {
    if (!candidate.dir || !existsSync(candidate.dir)) continue
    if (existsSync(path.join(candidate.dir, "platforms")) || existsSync(path.join(candidate.dir, "platform-tools"))) {
      return candidate
    }
  }
  return null
}

function gradleWrapper() {
  const name = isWindows ? "gradlew.bat" : "gradlew"
  return existsSync(path.join(androidDir, name)) ? name : ""
}

function findApk() {
  const dir = path.join(androidDir, "app", "build", "outputs", "apk", "debug")
  if (!existsSync(dir)) return ""
  const apk = readdirSync(dir).find((name) => name.endsWith(".apk"))
  return apk ? path.join(dir, apk) : ""
}

console.log("[yanfield-mobile] 环境自检")
const java = detectJava()
const sdk = detectSdk()
const wrapper = gradleWrapper()
console.log(`  JDK：${java ? `已就绪（${java.source}${java.dir ? "：" + java.dir : ""}）` : "缺失"}`)
console.log(`  Android SDK：${sdk ? `已就绪（${sdk.source}：${sdk.dir}）` : "缺失（ANDROID_HOME / ANDROID_SDK_ROOT 未配置，默认目录也不存在）"}`)
console.log(`  Gradle Wrapper：${wrapper ? "已就绪" : "缺失（需先执行 npx cap add android）"}`)

if (java?.dir) childEnv = { ...childEnv, JAVA_HOME: java.dir }
if (sdk) childEnv = { ...childEnv, ANDROID_HOME: sdk.dir, ANDROID_SDK_ROOT: sdk.dir }

if (!existsSync(path.join(mobileRoot, "node_modules", "@capacitor", "cli"))) {
  console.error("\n[yanfield-mobile] 缺少 Capacitor CLI：请先在 mobile/ 目录执行 npm install")
  process.exit(1)
}

if (!existsSync(androidDir)) {
  console.error("\n[yanfield-mobile] 缺少 android/ 工程：请先在 mobile/ 目录执行 npx cap add android")
  process.exit(1)
}

// local.properties 记录本机 SDK 绝对路径，已在 .gitignore 里忽略，绝不进仓库。
if (sdk) {
  const localProperties = path.join(androidDir, "local.properties")
  const line = `sdk.dir=${sdk.dir.replace(/\\/g, "/")}`
  const current = existsSync(localProperties) ? readFileSync(localProperties, "utf8") : ""
  if (!current.includes(line)) {
    writeFileSync(localProperties, `${line}\n`, "utf8")
    console.log(`  已写入 android/local.properties（${line}，该文件被 .gitignore 忽略）`)
  }
}

if (!sh(`node "${path.join("scripts", "build-web.mjs")}"`, mobileRoot)) {
  console.error("\n[yanfield-mobile] 前端打包失败")
  process.exit(1)
}
if (!sh(`node "${path.join("scripts", "patch-android.mjs")}"`, mobileRoot)) {
  console.error("\n[yanfield-mobile] 安卓工程修补失败")
  process.exit(1)
}
if (!sh("npx cap sync android", mobileRoot)) {
  console.error("\n[yanfield-mobile] cap sync android 失败")
  process.exit(1)
}

if (!java || !sdk || !wrapper) {
  console.log("\n[yanfield-mobile] 已跳过原生编译（前端构建与 Capacitor 同步均已完成）。")
  console.log("安装步骤：")
  console.log("  1. 安装 JDK 17 或 21（或直接用 Android Studio 自带的 jbr），并设置 JAVA_HOME。")
  console.log("  2. 安装 Android Studio 或 commandline-tools，然后设置 ANDROID_HOME 指向 SDK 目录。")
  console.log("  3. 在 SDK Manager 里安装对应版本的 platform-tools、build-tools 与 platforms。")
  console.log("  4. 回到本目录重新执行 npm run apk。")
  process.exit(0)
}

if (!sh(`${wrapper} assembleDebug`, androidDir)) {
  console.error("\n[yanfield-mobile] gradlew assembleDebug 失败")
  process.exit(1)
}

const apk = findApk()
if (!apk) {
  console.error("\n[yanfield-mobile] 构建完成但没有找到 .apk 产物")
  process.exit(1)
}
const size = (statSync(apk).size / (1024 * 1024)).toFixed(2)
console.log("\n[yanfield-mobile] Debug APK 构建完成")
console.log(`  路径：${apk}`)
console.log(`  体积：${size} MB`)
console.log(`  JDK：${java.dir || java.source}`)
console.log(`  SDK：${sdk.dir}`)
console.log("  安装：adb install -r \"" + apk + "\"")
