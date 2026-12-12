/**
 * 幂等修补 Capacitor 生成的安卓工程（重新 `cap add android` 之后也能再跑一次）：
 *
 * - 主 Activity 固定 android:windowSoftInputMode="adjustResize"，与阶段 3 的 visualViewport 配合，
 *   输入法弹起时底部 AI 输入区与审阅确认栏不会被遮挡；
 * - application 挂 network_security_config.xml：默认强制 HTTPS，只放行本机回环与显式列出的主机，
 *   绝不全局放开明文 HTTP。
 *
 * 注意：Android 网络安全配置只接受域名 / 字面 IP，不支持 CIDR 网段。
 * 因此内网与 Tailscale 地址需要逐个写进 mobile/cleartext-hosts.json（或环境变量
 * YANFIELD_MOBILE_CLEARTEXT_HOSTS，逗号分隔），本脚本会把它们写进配置。
 */
import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const androidDir = path.join(mobileRoot, "android")
const manifestPath = path.join(androidDir, "app", "src", "main", "AndroidManifest.xml")
const securityPath = path.join(androidDir, "app", "src", "main", "res", "xml", "network_security_config.xml")

if (!existsSync(manifestPath)) {
  console.error("[yanfield-mobile] 找不到 android/app/src/main/AndroidManifest.xml：请先执行 npx cap add android")
  process.exit(1)
}

async function readCleartextHosts() {
  const hosts = new Set(["localhost", "127.0.0.1"])
  const fromEnv = (process.env.YANFIELD_MOBILE_CLEARTEXT_HOSTS ?? "").split(",").map((item) => item.trim()).filter(Boolean)
  for (const host of fromEnv) hosts.add(host)
  const file = path.join(mobileRoot, "cleartext-hosts.json")
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(await readFile(file, "utf8"))
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.hosts) ? parsed.hosts : []
      for (const item of list) {
        const host = typeof item === "string" ? item : item?.host
        if (typeof host === "string" && host.trim()) hosts.add(host.trim())
      }
    } catch (error) {
      console.error(`[yanfield-mobile] cleartext-hosts.json 解析失败：${error instanceof Error ? error.message : String(error)}`)
      process.exit(1)
    }
  }
  return [...hosts]
}

const hosts = await readCleartextHosts()
const domains = hosts
  .map((host) => `    <domain includeSubdomains="false">${host}</domain>`)
  .join("\n")

const securityXml = `<?xml version="1.0" encoding="utf-8"?>
<!-- 由 mobile/scripts/patch-android.mjs 生成，请勿手改；改 mobile/cleartext-hosts.json 后重跑。 -->
<network-security-config>
  <!-- 默认强制 HTTPS：未显式放行的主机一律不允许明文 HTTP。 -->
  <base-config cleartextTrafficPermitted="false">
    <trust-anchors>
      <certificates src="system" />
    </trust-anchors>
  </base-config>

  <!-- 仅本机回环与显式列出的自托管 / 内网 / Tailscale 主机允许明文 HTTP。 -->
  <domain-config cleartextTrafficPermitted="true">
${domains}
  </domain-config>
</network-security-config>
`

await mkdir(path.dirname(securityPath), { recursive: true })
await writeFile(securityPath, securityXml, "utf8")

let manifest = await readFile(manifestPath, "utf8")
if (/android:windowSoftInputMode="[^"]*"/.test(manifest)) {
  manifest = manifest.replace(/android:windowSoftInputMode="[^"]*"/, 'android:windowSoftInputMode="adjustResize"')
} else {
  manifest = manifest.replace(
    /(<activity\b[^>]*android:name="\.MainActivity"[^>]*?)(\s*>)/s,
    '$1\n            android:windowSoftInputMode="adjustResize"$2',
  )
}
manifest = manifest.replace(/\s*android:usesCleartextTraffic="[^"]*"/g, "")
// 扫码走 getUserMedia：必须声明相机权限；摄像头不是必需硬件，没相机的设备照常可装。
if (!/android\.permission\.CAMERA/.test(manifest)) {
  manifest = manifest.replace(
    /(<uses-permission android:name="android\.permission\.INTERNET"\s*\/>)/,
    '$1\n    <uses-permission android:name="android.permission.CAMERA" />\n    <uses-feature android:name="android.hardware.camera" android:required="false" />',
  )
}
if (!/android:networkSecurityConfig=/.test(manifest)) {
  manifest = manifest.replace(
    /(<application\b[^>]*?)(\s*>)/s,
    '$1\n        android:networkSecurityConfig="@xml/network_security_config"$2',
  )
}
await writeFile(manifestPath, manifest, "utf8")

// Capacitor 模板的 build.gradle 留了一行行尾空格；顺手修净，保证 git diff --check 干净。
const buildGradlePath = path.join(androidDir, "build.gradle")
if (existsSync(buildGradlePath)) {
  const gradle = await readFile(buildGradlePath, "utf8")
  const trimmed = gradle.replace(/[ \t]+$/gm, "")
  if (trimmed !== gradle) await writeFile(buildGradlePath, trimmed, "utf8")
}

console.log(`[yanfield-mobile] android 工程已修补：adjustResize + network_security_config（明文放行 ${hosts.length} 个主机）`)
