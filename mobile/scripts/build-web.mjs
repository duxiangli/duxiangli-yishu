/**
 * 打包移动壳前端资源到 mobile/www/。
 *
 * - 入口 mobile/src/main.tsx，业务代码全部来自主仓 src/yanfield 与 client/（不复制第二套）；
 * - esbuild / react 等构建依赖从主仓 node_modules 解析，mobile/ 只额外提供 Capacitor 与 jsQR；
 * - 产物必须通过主仓同一套离线资源门禁（不得引入任何外部 CDN / 字体 / 埋点）。
 */
import { createRequire } from "node:module"
import { existsSync, statSync } from "node:fs"
import { copyFile, mkdir, readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const root = path.resolve(mobileRoot, "..")
const deskRoot = path.join(root, "src", "yanfield")
const outDir = path.join(mobileRoot, "www")

const require = createRequire(path.join(root, "package.json"))
const esbuild = require("esbuild")
const { assertOfflineArtifacts } = await import(pathToFileURL(path.join(root, "scripts", "offline-resources.mjs")).href)
const { emitThirdPartyNotices } = await import(pathToFileURL(path.join(root, "scripts", "third-party-notices.mjs")).href)

for (const required of ["client/styles.generated.css"]) {
  if (!existsSync(path.join(root, required))) {
    console.error(`[yanfield-mobile] 缺少 ${required}：请先在仓库根目录运行 npm run build`)
    process.exit(1)
  }
}

function cssModulePlugin() {
  return {
    name: "yanfield-css-module",
    setup(build) {
      build.onResolve({ filter: /\.module\.css$/ }, (args) => ({
        path: path.resolve(args.resolveDir, args.path),
        namespace: "cssmod",
      }))
      build.onLoad({ filter: /.*/, namespace: "cssmod" }, async (args) => {
        const css = await readFile(args.path, "utf8")
        const names = new Set()
        for (const match of css.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) names.add(match[1])
        const map = Object.fromEntries([...names].map((name) => [name, name]))
        return { contents: `export default ${JSON.stringify(map)}\n`, loader: "js" }
      })
    },
  }
}

function atAliasPlugin() {
  return {
    name: "yanfield-at",
    setup(build) {
      build.onResolve({ filter: /^@\// }, (args) => {
        if (args.path === "@/package.json") return { path: path.join(root, "package.json") }
        const base = path.join(deskRoot, args.path.slice(2))
        const candidates = [
          base,
          ...[".tsx", ".ts", ".jsx", ".js", ".mjs", ".css"].map((ext) => base + ext),
          ...["tsx", "ts", "js"].map((ext) => path.join(base, `index.${ext}`)),
        ]
        const found = candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
        if (!found) return { errors: [{ text: `找不到 ${args.path}` }] }
        return { path: found }
      })
    },
  }
}

const buildStamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z")
await mkdir(outDir, { recursive: true })

const appBuild = await esbuild.build({
  entryPoints: [path.join(mobileRoot, "src", "main.tsx")],
  outfile: path.join(outDir, "app.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "chrome120",
  jsx: "automatic",
  alias: {
    "next/link": path.join(root, "client", "shims", "link.tsx"),
    "next/navigation": path.join(root, "client", "shims", "navigation.ts"),
  },
  plugins: [atAliasPlugin(), cssModulePlugin()],
  loader: { ".css": "text" },
  define: { __YANFIELD_BUILD__: JSON.stringify(buildStamp) },
  minify: true,
  keepNames: true,
  legalComments: "none",
  metafile: true,
  logLevel: "info",
})

await copyFile(path.join(mobileRoot, "index.html"), path.join(outDir, "index.html"))
await copyFile(path.join(mobileRoot, "theme-init.js"), path.join(outDir, "theme-init.js"))
await copyFile(path.join(root, "icon.svg"), path.join(outDir, "icon.svg"))
for (const asset of [
  "favicon.ico",
  "favicon.png",
  "apple-touch-icon.png",
  "icon-192.png",
  "icon-512.png",
  "manifest.webmanifest",
]) {
  await copyFile(path.join(root, "assets", "brand", asset), path.join(outDir, asset))
}
await emitThirdPartyNotices({
  target: "mobile",
  outDir,
  metafiles: [appBuild.metafile],
  cwd: process.cwd(),
  packageRoots: [mobileRoot, root],
})
await assertOfflineArtifacts(outDir, mobileRoot)
console.log("[yanfield-mobile] built mobile/www (app.js + index.html; offline resource gate ok)")
