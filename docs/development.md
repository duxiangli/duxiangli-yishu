# 开发说明

## 一、准备环境

需要 Node.js ≥ 22.19（构建、自检、本地服务与测试都依赖它）。

```bash
npm ci
```

依赖只用于构建与开发（esbuild、Tailwind CLI、React、Tiptap、TypeScript 等）。如要参与移动端构建，再安装移动端依赖：

```bash
npm ci --prefix mobile
```

## 二、命令速查

| 命令 | 用途 |
| --- | --- |
| `npm run build` | 生成路由表 → 编译样式 → 打 `dist/standalone/` |
| `npm run build:standalone` / `npm run start:standalone` | 只构建 / 启动本地独立服务 |
| `npm run build:desktop` / `npm run start:desktop` | 构建 / 启动 Electron 桌面壳 |
| `npm run check` | `check.mjs` + i18n + 架构边界 + `tsc --noEmit` |
| `npm run check:cleanroom` | 核对洁净室台账与仓库真实文件 |
| `npm test` | 单元测试 + 构建 + `check.mjs` + 独立版冒烟 |
| `npm run test:cleanroom` | 各阶段契约测试（导出、边界、静态红线、SSR） |
| `npm run test:p0` | 锁、恢复事务、试读包、凭据库、导入 |
| `npm run test:audit` | 安全审计回归（三批） |
| `npm run test:memory` | 记忆引擎、弧线压缩、上下文评估、冷重建 |
| `npm run test:sync` | 同步合并与桌面同步 |
| `npm run test:extended` | Agent V2、多 provider、ZIP AI、梗库、移动端阶段、PBT |
| `npm run test:e2e:ui` | 设置页与梗库的真实浏览器 E2E |
| `npm run test:standalone` | 独立版完整回归（多轮冒烟 + 导入 + 恢复 + 离线） |
| `npm run test:desktop` | 桌面构建 + Electron 冒烟 |
| `npm run eval:ai` | 检索与上下文评测 |
| `npm run sbom` | 生成 SBOM（发布工作流使用） |

## 三、构建管线

1. **路由表**：`scripts/build.mjs` 扫描 `src/yanfield/app/api/**/route.ts`，写出 `src/generated/routes.js`（路径到处理函数的映射），运行时由 `src/http.ts` 的 Trie 匹配器使用。该文件是构建产物，已被忽略，不要手改或提交。
2. **样式编译**：`client/app.css` 引入 Tailwind 并 `@source` 扫描 `src/yanfield`，再合并 `src/yanfield/app/globals.css`；`@tailwindcss/cli --minify` 产出 `client/styles.generated.css`，同时拼入 `EditorStatusBar.module.css` 等模块样式。
3. **打包**：`scripts/build-standalone.mjs` 用 esbuild 生成 `dist/standalone/server.mjs`（Node）与 `dist/standalone/app.js`（浏览器），并执行离线资源门禁——产物中不得出现外链资源或被禁用的 CDN 域名。`scripts/build-desktop.mjs` 额外生成 `dist/desktop/main.cjs` 与 `preload.cjs`。
4. **路径别名**：`@/` 指向 `src/yanfield/`，各入口与组件统一使用；`@/package.json` 在打包时指向仓库根清单，使接口与「关于」页读取同一个版本号。

## 四、本地联调

不要直接用正在写作用的数据库调试。推荐另起一份隔离实例：

```bash
npm run build:standalone
YANFIELD_PORT=4761 YANFIELD_DB_PATH=.tmp-test/dataA/yanfield.db npm run start:standalone
```

- 终端会打印**带 token 的地址**（类似 `http://127.0.0.1:4761/?token=…`）。裸地址缺少会话令牌，一定被拒；请复制打印出的那条链接。
- 改完运行时代码后重新执行 `npm run build:standalone` 并重启服务；纯前端改动通常刷新即可。
- 调试 AI 请求时建议使用专门的书稿或示例作品，避免把实验候选写进真实稿件。

## 五、界面核查

仓库不强制依赖浏览器自动化，但本地可用 Chrome 无头模式快速截图：

```bash
chrome --headless=new --no-sandbox --disable-gpu --disable-crash-reporter \
  --user-data-dir=.tmp-test/profile --hide-scrollbars \
  --window-size=1400,950 --screenshot=out.png "http://127.0.0.1:4761/?token=<token>"
```

需要点击、等待流式输出等交互时，连接 `/json/version` 返回的 `webSocketDebuggerUrl`，用 CDP 发 `Runtime.evaluate` 与 `Input.dispatchMouseEvent` 更稳定。

## 六、两个常见陷阱

**浏览器包混入服务端模块。** 从客户端组件导出工具函数时，先看它所在模块 import 了什么。如果间接引入 `repo`（`node:sqlite`），esbuild 会直接报 `Could not resolve "node:sqlite"`。纯函数请放到不带服务端依赖的文件。

**编码与换行被改坏。** 用脚本批量改源码时务必指定 UTF-8 与 LF：`io.open(path, "w", encoding="utf-8", newline="\n")`。不要用 PowerShell 的 `Get-Content -Raw` 搭配 `WriteAllText`——它会按 ANSI 代码页解码，静默破坏所有非 ASCII 字符。

另外，部分宿主环境会注入 `ELECTRON_RUN_AS_NODE=1`，让 Electron 退化成普通 Node。跑 `build:desktop`、`test:desktop` 或桌面冒烟前先清掉该环境变量。

## 七、发布流程

日常 push 与 PR 只跑 CI；版本号在 PR 中修改：

```bash
npm version patch --no-git-tag-version   # 只更新 package.json 与 lockfile
```

PR 合并后，在合并后的 `main` 上打标签并推送：

```bash
git checkout main
git pull origin main
git tag vX.Y.Z
git push origin vX.Y.Z
```

只有推送 `v*` 标签才会触发 [发布工作流](../.github/workflows/release.yml)：

1. 核对标签与 `package.json` 版本一致；
2. Linux 上安装主仓与移动端依赖，执行 `npm test` 与 `npm run check`；
3. 生成 SBOM 并上传 `yishu-sbom.cdx.json`；
4. Windows 上跑 `test:desktop`，再用 `dist:win -- --publish never` 打 NSIS 安装包，生成 `SHA256SUMS-win.txt`；
5. 汇总产物创建 GitHub Release（带连字符的标签自动标为预发布）。

`dist/` 与 `release/` 属于构建产物，不入库。

## 八、目录导航

```
client/            共享 Web 壳（app.tsx、app.css、shims）
standalone/        独立本地服务与浏览器入口
desktop/           Electron 主进程、preload 与更新策略
mobile/            Capacitor 安卓壳与构建脚本
deploy/cloud-hub/  云端中枢容器与反代模板
scripts/           build / check / smoke / 测试脚本
src/http.ts        HTTP 管道（Trie 路由、鉴权、JSON、SSE）
src/yanfield/
  app/             页面与 API 路由
  components/      UI 组件（按领域划分）
  lib/             领域逻辑、SQLite、AI、记忆、同步、导入导出
docs/              中文文档；docs/en/ 英文文档；docs/adr/ 决策记录
```

桌面端加密、双数据目录、`.yanfield` 文件关联与更新器说明见 [桌面版开发与分发](desktop.md)。
