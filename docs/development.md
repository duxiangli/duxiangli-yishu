# 开发说明

## 一、环境

- Node.js ≥ 22.19（构建、自检与运行本地服务都用它）。

```bash
npm ci
```

只装构建依赖（esbuild、Tailwind CLI、React 类型等）。安装端不会执行任何安装脚本。

## 二、常用命令

| 命令 | 作用 |
| --- | --- |
| `npm run build` | 生成路由表 → 编译 CSS → 打包 `dist/standalone/` |
| `npm run check` | 清单自检（package.json、LICENSE 声明、品牌资源、英文词典、`dist/standalone` 产物）+ i18n + 架构边界 + typecheck |
| `npm test` | 单元测试 + 构建 + `check.mjs` + 独立版冒烟 |
| `npm run build:standalone` / `npm run start:standalone` | 只构建 / 启动本地独立服务 |
| `npm run build:desktop` / `npm run start:desktop` | 构建 / 启动 Electron 桌面壳 |
| `npm run test:p0` | 锁、恢复日志 / 事务、试读包、凭据库、导入 |
| `npm run test:audit` | 三批安全审计回归 |
| `npm run test:memory` | 记忆引擎、弧线压缩、上下文评估、冷重建 |
| `npm run test:sync` | 同步合并与桌面同步 |
| `npm run test:extended` | Agent V2、多 provider、ZIP AI、梗库、移动端阶段、PBT |
| `npm run test:e2e:ui` | 设置页与梗库的真实浏览器 E2E |
| `npm run test:standalone` | 独立版完整回归（M3–M5.3、导入、恢复、离线） |
| `npm run test:desktop` | 桌面构建 + Electron 冒烟 |

## 三、构建链

`scripts/build.mjs` 做三件事：

1. **路由表**：扫描 `src/yanfield/app/api/**/route.ts`，生成 `src/generated/routes.js`（`{ 路径: { GET, POST, … } }`）。这个文件是构建产物，不入库（见 `.gitignore`）。
2. **样式**：`client/app.css` 里 `@import "tailwindcss"` + `@source` 扫描 `src/yanfield`，再 `@import "../src/yanfield/app/globals.css"`；用 `@tailwindcss/cli --minify` 输出 `client/styles.generated.css`，并追加 `EditorStatusBar.module.css`。
3. **别名**：`@/` 指向 `src/yanfield/`，供写作台与各入口导入业务模块。

`scripts/build-standalone.mjs` 用 esbuild 打 `dist/standalone/server.mjs`（Node）与 `dist/standalone/app.js`（浏览器），并过一遍离线资源门禁（产物里不允许出现外链资源与禁用 CDN 域名）。`scripts/build-desktop.mjs` 追加 `dist/desktop/main.cjs` 与 `preload.cjs`。

`@/package.json` 在打包时指向仓库根清单，使 API 与「关于」页共用一个版本号。

## 四、两个容易踩的坑

**1. 不要把服务端模块拖进浏览器包。**
给客户端组件导出工具函数时，注意它所在的模块 import 了什么。例如把一个用到 `repo`（`node:sqlite`）的函数放进客户端组件的 import 链，esbuild 会报 `Could not resolve "node:sqlite"`。纯函数放到不含服务端依赖的模块里。

**2. 改文件要显式指定编码与换行。**
用脚本批量改源码时写 `io.open(path, "w", encoding="utf-8", newline="\n")`，否则整文件变成 CRLF，diff 会炸。**不要用 PowerShell 的 `Get-Content -Raw` + `[IO.File]::WriteAllText` 改文件**——这对组合会把 UTF-8 按 ANSI 代码页解码，静默损坏所有非 ASCII 字符。

## 五、本地联调

推荐做法：单独起一个实例，别碰正在用的那个。

1. 构建并起服务：

   ```bash
   npm run build:standalone
   YANFIELD_PORT=4761 YANFIELD_DB_PATH=.tmp-test/dataA/yanfield.db npm run start:standalone
   ```

   用 `YANFIELD_DB_PATH` 指向一份隔离数据库，避免写你的真实书稿。

2. 日志里会打印**带 token 的地址**（`http://127.0.0.1:4761/?token=…`）。裸地址会被拒，必须用这条链接。

3. 后续修改运行代码时执行 `npm run build:standalone`，再重启实例。

## 六、界面验证（可选）

仓库不依赖浏览器自动化，但本地可以用 Chrome 无头模式截图核对：

```bash
chrome --headless=new --no-sandbox --disable-gpu --disable-crash-reporter \
  --user-data-dir=.tmp-test/profile --hide-scrollbars \
  --window-size=1400,950 --screenshot=out.png "http://127.0.0.1:4761/?token=<token>"
```

需要交互（点击、等待流式输出）时，用 CDP 驱动更稳：连上 `/json/version` 的 `webSocketDebuggerUrl`，发 `Runtime.evaluate` 与 `Input.dispatchMouseEvent`。

## 七、发布检查清单

日常 push 和 PR 只运行 CI。版本号在 PR 里改好（不要在合并后的 `main` 上补）：

```bash
npm version patch --no-git-tag-version   # 只改 package.json 与 lockfile，不打 tag
```

PR 合并后再给合并提交打 tag：

```bash
git checkout main
git pull origin main
git tag vX.Y.Z
git push origin vX.Y.Z
```

**只有推 tag 才会触发发布**；PR 合并本身不会发布。

推送 `v*` 标签后，[发布工作流](../.github/workflows/release.yml) 会核对标签与包版本，然后在 Linux 上跑 `npm ci` / `npm test` / `npm run check` 并生成 SBOM，在 Windows 上跑 `test:desktop` 与 `dist:win` 产出安装包与校验和，最后创建 GitHub Release。版本号按需用 `patch` / `minor` / `major`。

`dist/` 由构建生成，不入库。

## 八、目录速览

```
client/            共享 Web 壳：app.tsx、app.css、shims/
standalone/        本地独立服务与 Web 入口
desktop/           Electron 桌面壳
mobile/            Capacitor 安卓壳与构建脚本
deploy/cloud-hub/  云端中枢的容器化与反代模板
scripts/           build / check / smoke / 测试
src/http.ts        HTTP 管道：鉴权、JSON、错误、SSE
src/yanfield/
  app/             页面与 API 路由（Next 风格）
  components/      UI：editor / ai / library / settings / ui(kit)
  lib/             领域类型、SQLite、repo、AI provider / agent / diff / memory / sync
docs/              功能、AI 与费用、架构、开发、常见问题、桌面端、ADR
```

## 九、独立版与桌面版

OS Key 加密、双数据目录分工、`.yanfield` 文件关联、更新器与分发说明见 [桌面版开发与分发](desktop.md)。
