/**
 * Build the desktop shell into dist/desktop/ (main.cjs + brand icons from assets/brand).
 * Run after scripts/build-standalone.mjs: the shell serves dist/standalone.
 * The DSH plugin artifacts are not touched.
 */
import { build } from "esbuild"
import { existsSync, statSync } from "node:fs"
import { copyFile, mkdir } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { assertOfflineArtifacts } from "./offline-resources.mjs"
import { emitThirdPartyNotices } from "./third-party-notices.mjs"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const outDir = path.join(root, "dist", "desktop")
const resourcesDir = path.join(outDir, "resources")

if (!existsSync(path.join(root, "dist", "standalone", "server.mjs"))) {
  console.error("[yanfield] 缺少 dist/standalone：请先运行 npm run build:standalone")
  process.exit(1)
}


/* ------------------------------ bundle ------------------------------ */

const brandDir = path.join(root, "assets", "brand")
await mkdir(resourcesDir, { recursive: true })
// 图标取自 assets/brand（scripts/brand-assets.py 生成），与网页端、Android 端同一套源图。
await copyFile(path.join(brandDir, "icon-256.png"), path.join(resourcesDir, "icon.png"))
await copyFile(path.join(brandDir, "icon.ico"), path.join(resourcesDir, "icon.ico"))
await copyFile(path.join(brandDir, "tray.png"), path.join(resourcesDir, "tray.png"))

const mainBuild = await build({
  entryPoints: [path.join(root, "desktop", "main.ts")],
  outfile: path.join(outDir, "main.cjs"),
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node22",
  external: ["electron"],
  alias: {
    "next/server": path.join(root, "src", "shims", "next-server.ts"),
  },
  plugins: [{
    name: "yanfield-at",
    setup(build) {
      build.onResolve({ filter: /^@\// }, (args) => {
        const deskRoot = path.join(root, "src", "yanfield")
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
  }],
  legalComments: "none",
  metafile: true,
  logLevel: "info",
  // The desktop shell always passes staticDir; no CLI auto-run lives in server.ts.
  define: { "import.meta.url": '""' },
  banner: { js: "// yanfield desktop shell. Built by scripts/build-desktop.mjs." },
})

const preloadBuild = await build({
  entryPoints: [path.join(root, "desktop", "preload.ts")],
  outfile: path.join(outDir, "preload.cjs"),
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node22",
  external: ["electron"],
  legalComments: "none",
  metafile: true,
  logLevel: "info",
})

await emitThirdPartyNotices({
  target: "desktop",
  outDir,
  metafiles: [mainBuild.metafile, preloadBuild.metafile],
  cwd: process.cwd(),
  manifestPaths: [path.join(root, "dist", "standalone", "bundle-manifest.json")],
  packageRoots: [root],
})
await assertOfflineArtifacts(outDir, root)
console.log("[yanfield] built dist/desktop (main.cjs + preload.cjs + resources; offline resource gate ok)")
