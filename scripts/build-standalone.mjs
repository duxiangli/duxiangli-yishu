/**
 * 独立版（本地软件形态）构建脚本：先执行 scripts/build.mjs 生成路由表与样式，
 * 再把浏览器端与服务端打包进 dist/standalone/，最后校验离线资源与第三方声明。
 */
import { build } from "esbuild";
import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertOfflineArtifacts } from "./offline-resources.mjs";
import { emitThirdPartyNotices } from "./third-party-notices.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, "..");
const sourceRoot = path.join(projectRoot, "src", "yanfield");
const outputDir = path.join(projectRoot, "dist", "standalone");

const PREREQUISITES = ["src/generated/routes.js", "client/styles.generated.css"];
for (const artifact of PREREQUISITES) {
  if (!existsSync(path.join(projectRoot, artifact))) {
    console.error(`[yanfield] 缺少 ${artifact}：请先运行 npm run build`);
    process.exit(1);
  }
}

const SOURCE_SUFFIXES = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".css"];
const INDEX_NAMES = ["index.tsx", "index.ts", "index.js"];

function locateModule(specifier) {
  if (specifier === "@/package.json") return path.join(projectRoot, "package.json");
  const stem = path.join(sourceRoot, specifier.slice(2));
  const attempts = [stem, ...SOURCE_SUFFIXES.map((suffix) => stem + suffix)];
  for (const entryName of INDEX_NAMES) attempts.push(path.join(stem, entryName));
  for (const candidate of attempts) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function aliasResolverPlugin() {
  return {
    name: "yf-alias-at",
    setup(task) {
      task.onResolve({ filter: /^@\// }, (args) => {
        const destination = locateModule(args.path);
        if (destination === null) {
          return { errors: [{ text: `找不到 ${args.path}` }] };
        }
        return { path: destination };
      });
    },
  };
}

function cssClassExportsPlugin() {
  return {
    name: "yf-css-class-exports",
    setup(task) {
      task.onResolve({ filter: /\.module\.css$/ }, (args) => ({
        namespace: "cssmod",
        path: path.resolve(args.resolveDir, args.path),
      }));
      task.onLoad({ filter: /.*/, namespace: "cssmod" }, async (args) => {
        const stylesheet = await readFile(args.path, "utf8");
        const mapping = {};
        for (const hit of stylesheet.matchAll(/\.((?:-?)[_a-zA-Z][\w-]*)/g)) {
          const className = hit[1];
          if (className) mapping[className] = className;
        }
        return {
          loader: "js",
          contents: `export default ${JSON.stringify(mapping)}\n`,
        };
      });
    },
  };
}

const stamp = new Date().toISOString().slice(0, 19) + "Z";
await mkdir(outputDir, { recursive: true });

const browserBundle = await build({
  outfile: path.join(outputDir, "app.js"),
  entryPoints: [path.join(projectRoot, "standalone", "main.tsx")],
  platform: "browser",
  format: "iife",
  bundle: true,
  target: "chrome120",
  jsx: "automatic",
  loader: { ".css": "text" },
  alias: {
    "next/navigation": path.join(projectRoot, "client", "shims", "navigation.ts"),
    "next/link": path.join(projectRoot, "client", "shims", "link.tsx"),
  },
  plugins: [aliasResolverPlugin(), cssClassExportsPlugin()],
  define: { __YANFIELD_BUILD__: JSON.stringify(stamp) },
  keepNames: true,
  minify: true,
  legalComments: "none",
  metafile: true,
  logLevel: "info",
});

const nodeBanner = [
  "// yanfield standalone server bundle (scripts/build-standalone.mjs)",
  'import * as nodeModule from "node:module";',
  "const require = nodeModule.createRequire(import.meta.url);",
].join("\n");

const serverBundle = await build({
  outfile: path.join(outputDir, "server.mjs"),
  entryPoints: [path.join(projectRoot, "standalone", "cli.ts")],
  platform: "node",
  format: "esm",
  bundle: true,
  target: "node22",
  alias: {
    "next/server": path.join(projectRoot, "src", "shims", "next-server.ts"),
  },
  plugins: [aliasResolverPlugin()],
  legalComments: "none",
  metafile: true,
  logLevel: "info",
  banner: { js: nodeBanner },
});

const STATIC_FILES = [
  "standalone/index.html",
  "standalone/theme-init.js",
  "standalone/cloud-fallback.html",
  "standalone/cloud-fallback.js",
  "icon.svg",
];
for (const relative of STATIC_FILES) {
  await copyFile(path.join(projectRoot, relative), path.join(outputDir, path.basename(relative)));
}

// 易书品牌图标：标签页、iOS 主屏、PWA 安装入口。源图统一由 scripts/brand-assets.py 生成。
const BRAND_FILES = [
  "favicon.ico",
  "favicon.png",
  "apple-touch-icon.png",
  "icon-192.png",
  "icon-512.png",
  "manifest.webmanifest",
];
for (const brandFile of BRAND_FILES) {
  await copyFile(
    path.join(projectRoot, "assets", "brand", brandFile),
    path.join(outputDir, brandFile),
  );
}

await emitThirdPartyNotices({
  cwd: process.cwd(),
  metafiles: [browserBundle.metafile, serverBundle.metafile],
  outDir: outputDir,
  target: "standalone",
});
await assertOfflineArtifacts(outputDir, projectRoot);
console.log("[yanfield] built dist/standalone (server.mjs + app.js + index.html; offline resource gate ok)");
