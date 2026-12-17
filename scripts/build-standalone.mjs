/**
 * Build the standalone (local software) artifacts into dist/standalone/.
 * Run after scripts/build.mjs: it reuses the generated route table and CSS.
 * The DSH plugin artifacts are not touched.
 */
import { build } from "esbuild"
import { existsSync, statSync } from "node:fs"
import { copyFile, mkdir, readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { assertOfflineArtifacts } from "./offline-resources.mjs"
import { emitThirdPartyNotices } from "./third-party-notices.mjs"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const deskRoot = path.join(root, "src", "yanfield")
const outDir = path.join(root, "dist", "standalone")

for (const required of ["src/generated/routes.js", "client/styles.generated.css"]) {
  if (!existsSync(path.join(root, required))) {
    console.error(`[yanfield] 缺少 ${required}：请先运行 npm run build`)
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
        return {
          contents: `export default ${JSON.stringify(map)}\n`,
          loader: "js",
        }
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

const appBuild = await build({
  entryPoints: [path.join(root, "standalone", "main.tsx")],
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

const serverBuild = await build({
  entryPoints: [path.join(root, "standalone", "cli.ts")],
  outfile: path.join(outDir, "server.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  alias: {
    "next/server": path.join(root, "src", "shims", "next-server.ts"),
  },
  plugins: [atAliasPlugin()],
  legalComments: "none",
  metafile: true,
  logLevel: "info",
  banner: { js: "// yanfield standalone server. Built by scripts/build-standalone.mjs.\nimport { createRequire as __yfCreateRequire } from \"node:module\"; const require = __yfCreateRequire(import.meta.url);" },
})

await copyFile(path.join(root, "standalone", "index.html"), path.join(outDir, "index.html"))
await copyFile(path.join(root, "standalone", "theme-init.js"), path.join(outDir, "theme-init.js"))
await copyFile(path.join(root, "standalone", "cloud-fallback.html"), path.join(outDir, "cloud-fallback.html"))
await copyFile(path.join(root, "standalone", "cloud-fallback.js"), path.join(outDir, "cloud-fallback.js"))
await copyFile(path.join(root, "icon.svg"), path.join(outDir, "icon.svg"))
// 易书品牌图标：标签页、iOS 主屏、PWA 安装入口。源图统一由 scripts/brand-assets.py 生成。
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
await emitThirdPartyNotices({ target: "standalone", outDir, metafiles: [appBuild.metafile, serverBuild.metafile], cwd: process.cwd() })
await assertOfflineArtifacts(outDir, root)
console.log("[yanfield] built dist/standalone (server.mjs + app.js + index.html; offline resource gate ok)")
