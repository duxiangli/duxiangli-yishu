# AGENTS.md

面向在本仓库工作的 AI 编码代理。动手前请读完本文件；如果用户的要求与这里的规则冲突，先停下来向仓库所有者确认。

## 1. 项目定位

**易书（Yishu）** 是本地优先的长篇小说写作台：书架、三栏写作台（目录 / 正文 / AI 助手）、大纲、角色与世界观资料、故事档案，以及逐段可审阅的 AI 修订。一份领域核心同时服务四个运行端：

| 运行端 | 入口目录 | 要点 |
| --- | --- | --- |
| 独立本地 Web 服务 | `standalone/` | 回环 `127.0.0.1`（默认 `4780`），每次启动生成 CSPRNG 会话令牌；裸地址会被拒绝 |
| Electron 桌面端 | `desktop/` | 内嵌同一服务，沙箱窗口、托盘、单实例锁、`.yanfield` 文件关联、系统钥匙串加密、可选更新检查 |
| 云端中枢（Cloud Hub） | `deploy/cloud-hub/` | 同一服务容器化常驻；非回环监听必须配置 `YANFIELD_ACCESS_TOKEN`，否则拒绝启动 |
| Android 移动端 | `mobile/` | Capacitor 外壳复用同一套前端；离线草稿、断线续接、二维码配对 |

界面双语（简体中文 / English），跟随应用语言设置；中文入口名「易书」，英文入口名 **Yishu**。书稿、书名、章节标题等作者内容永不翻译；AI 回复跟随作者使用的语言。

数据默认只在本机：SQLite（`node:sqlite`，WAL + 版本化迁移，当前 `SCHEMA_VERSION = 19`）保存书稿、资料、会话、AI 任务与设置；模型服务凭据独立放在 `secrets.enc.json`（系统钥匙串或本地 AES-256-GCM 主密钥），不进入书稿数据库、普通备份或快照。

## 2. 目录地图

```
src/yanfield/
  app/                 页面与 Next 风格 API 路由（route.ts 在构建期被扫描成路由树）
  components/          按领域拆分的 UI：editor / ai / library / outline / settings /
                       cards / archives / narrative / sandbox / stats / ui(kit) / diff ...
  lib/
    ai/                模型网关、Agent 循环、上下文、费用、诊断
      providers/       openai-chat / openai-responses / anthropic / gemini / ollama / router / security
      agent/           v2 循环、内置工具、主编流水线、任务续传
    db/                connection / schema / migrations / backup-* / runtime-reconcile
    backup/            恢复日志、原子恢复事务、预检
    memory/            确定性记忆引擎（每部作品 books/<novelId>/memory.db）
    sync/              diff3 三路合并
    i18n/              运行时与英文词典（en/<domain>.ts）
    import/ export/    六格式导入（防 zip 炸弹）与 EPUB 3 导出
    locks/ mcp/ memes/ secrets/ review/ universe/ stats/ ...
  lib/types.ts         共享领域类型
client/                共享 Web 壳：app.tsx、app.css、shims/
standalone/            本地独立服务与浏览器入口
desktop/               Electron 主进程、preload、更新策略
mobile/                Capacitor 工程与构建脚本
deploy/cloud-hub/      容器与反代模板
scripts/               build* / check* / smoke* / *.test.mjs
docs/                  中文文档；docs/en/ 英文文档；docs/adr/ 架构决策
```

导入别名 `@/` 指向 `src/yanfield/`。

## 3. 运行时形态与关键约定

- **浏览器侧**：`standalone/main.tsx` 与 `mobile/src/main.tsx` 在宿主元素上挂开放 Shadow DOM，注入编译后的 CSS 并挂载 React。菜单、弹窗、toast 统一进入 `.yf-portal`（`yanfieldPortal()`）；固定浮层按宿主面板的矩形定位（`yanfieldPanelBounds()`），因为它在 document 顶层之外。
- **Shadow DOM 与事件**：document 级监听里 `event.target` 会被重定向到宿主元素，判断「点击外部」必须用 `event.composedPath()`（仓内封装 `isInsideComposedPath`），不要退回 `event.target`。Tailwind v4 的 `@property` 在 shadow root 内不生效，入口会把声明复制到 `document.head` 注册一次。
- **服务端**：`standalone/server.ts` 只监听回环；非回环绑定需 `YANFIELD_ACCESS_TOKEN`（≥ 16 字符）。静态外壳带严格 CSP 与安全头，并校验 Host、Origin、`Sec-Fetch-Site` 与会话令牌（`yf_session` cookie 或 `x-yanfield-token` 头）。启动日志打印的 `authUrl` 才带令牌。
- **HTTP 分发**：`src/http.ts` 用 Trie（`ROUTE_TREE` / `matchRoute`）匹配 `/yanfield/api/*`，统一做鉴权、JSON 包装与 SSE；路由表由 `scripts/build.mjs` 生成到 `src/generated/routes.js`。
- **数据层**：`lib/db/connection.ts` 管单例连接、PRAGMA、迁移与 SAVEPOINT 嵌套事务；表结构在 `schema.ts`，增量升级在 `migrations.ts`。整库恢复走恢复日志与 `WorkspaceMutationLock`（三阶段原子回滚）。
- **两个目录别混**：书稿库与凭据库位于用户数据目录的 `Yanfield/`（可用 `YANFIELD_DB_PATH` 指定数据库）；桌面偏好与系统加密密钥位于桌面壳固定的 `userData` 目录（`desktop/main.ts` 通过 `app.setName` + `app.setPath("userData", …)` 钉住）。**不要改名或迁移这个目录**，否则会打断本机书稿库和凭据。
- **AI 流水线**：SSE 接口 → `runAgent` 原生工具循环 → 只读检索资料、提交待审阅候选 → 作者在正文或面板逐项保留 / 还原 → 显式应用或撤回。stdio MCP 工具默认关闭，仅允许 `enabled && trusted` 的白名单工具，并校验 `realpath()`；工具返回按不可信数据处理。

## 4. 常用命令

需要 Node.js ≥ 22.19。

```bash
npm ci
npm run build              # 路由表 → CSS → dist/standalone
npm run build:standalone   # 仅构建独立版
npm run start:standalone   # 启动 dist/standalone/server.mjs
npm run build:desktop      # 独立版 + 桌面端 bundle
npm run start:desktop      # electron dist/desktop/main.cjs
npm run check              # check.mjs + i18n + 架构边界 + tsc --noEmit
npm run check:cleanroom    # 台账与真实文件对账
npm test                   # 单元测试 + 构建 + check.mjs + 独立版冒烟
npm run test:cleanroom     # 各阶段契约测试
npm run test:p0            # 锁、恢复事务、试读包、凭据库、导入
npm run test:audit         # 安全审计回归三批
npm run test:memory        # 记忆引擎、弧线压缩、上下文评估、冷重建
npm run test:sync          # 同步合并与桌面同步
npm run test:extended      # Agent V2、多 provider、ZIP AI、梗库、移动端、PBT
npm run test:e2e:ui        # 设置页与梗库真实浏览器 E2E
npm run test:desktop       # 桌面构建 + Electron 冒烟（需移除 ELECTRON_RUN_AS_NODE）
npm run eval:ai            # 检索与上下文评测
```

- `src/generated/`、`client/styles.generated.css`、`dist/`、`release/` 均为产物，不入库、不手改。
- 校验脚本会拦截：缺失英文词条、重复词典键、浏览器代码引入服务端 / `node:sqlite`、`lib/` 新循环依赖。详见 [docs/development.md](docs/development.md)。

## 5. 编写约定

### 5.1 TypeScript / React

- 两空格缩进、双引号、结尾分号；客户端组件首行 `"use client"`；服务端模块不得进入浏览器包。
- 统一使用 `src/yanfield/components/ui/kit.tsx` 的基础件（Button、IconButton、Dialog、Sheet、Select、Toast、ConfirmDialog、Spinner、Tooltip），不要另造浮层。
- 图标按钮必须有 `aria-label`，弹窗必须有标题，破坏性操作必须二次确认。
- 不要随意重命名领域字段或数据库列：它们跨越服务端与客户端，也关系到既有数据库兼容。

### 5.2 样式与主题

- 只用设计 token 与既有 Tailwind 工具类（`text-ink`、`bg-surface`、`border-line` 等）；不写裸十六进制颜色。
- 所有浮层走 `.yf-portal`；不要依赖 `document.body` 做布局，也不要写假设 light DOM 目标的全局监听。
- 改动布局时同时看亮色（宣纸）与暗色（夜航），以及窄屏（约 860px）与桌面（约 1440px）。

### 5.3 数据与接口

- SQL 只写在 `lib/db/` 的仓储中，组件与路由文件不直接写 SQL。
- 路由处理器抛 `ApiError` / `notFound()` / `bad()`，由 `src/http.ts` 包成 `{ error }`；服务端中文报错需同步在 `lib/i18n/en/server.ts` 补英文词条。
- 错误、日志与遥测里绝不出现密钥、API Key 或用户绝对路径。
- 长任务走 SSE，必须保留中止与清理路径。

### 5.4 国际化（强约束）

- 词典键是中文原串；英文在 `src/yanfield/lib/i18n/en/<域>.ts`（common、library、editor、ai、settings、cards、outline、archives、landing、presets、server 等），由 `en.ts` 汇总。
- React 内用 `useT()`（局部变量叫 `tr` 或 `t` 均可）；非 React 代码用 `@/lib/i18n/core` 的 `t`，但不要在模块顶层调用以免语言被固化。翻译函数不要改名为 `translate`，静态扫描依赖 `tr(` / `t(`。
- 插值用命名占位符：`tr("共 {count} 部作品", { count })`；双语占位符名必须一致。复数用 `{ one, other }`。
- 模块级常量保存中文 label，渲染时 `tr(item.label)`。
- 作者内容（书名、卷名、章名、正文、角色名、演示书稿）不翻译。
- 验证时中英文各切一遍，覆盖书架、概览、写作台、AI 面板、设置、弹窗、toast 与空状态。

### 5.5 提示词与预设

- 内置预设的中文名与中文提示词在 `lib/defaults.ts`；英文正文在 `lib/ai/preset-en.ts`，按中文预设名索引；两边的占位符集合必须一致（`{{novelTitle}}`、`{{context}}`、`{{message}}`、`{{words}}` 等）。
- `resolvePreset(..., locale)` 按请求语言选英文正文；浏览器发送 `getYanfieldLocale()`。
- 系统提示词统一经 `withLanguageDirective(prompt, locale)` 追加语言指令；描述写作技艺，不绑定特定市场的网文套路。
- 档案抽取模板里的 JSON 键与枚举值不要翻译。

### 5.6 文档

- 中英文文档保持同步：中文在 `docs/`，英文在 `docs/en/`，另有根目录 `README.md` / `README.en.md`。
- 英文文档用美式拼写（color、license、organize、normalize、center、catalog）。
- 文档里的界面名称要对应真实 UI 标签；引用报错时贴代码实际产出的文本，不要杜撰。
- 每个相对链接都必须在仓库内可解析；新增或改名文档后同步更新索引。

## 6. 测试与质量门禁

- 任何实现改动都要跑 `npm test` 与 `npm run check`；涉及对应领域时再跑专项套件。
- 契约测试在 `scripts/cr*-contracts.test.mjs`，验证公开导出、浏览器边界、静态红线与 SSR，并登记在 `package.json` 的 `test:cleanroom`；不要留下游离测试脚本。
- 新行为优先写一个先在旧代码上失败（或暴露缺口）的测试，再实现。修复 bug 时补一条会复现该 bug 的断言。
- `docs/cleanroom-manifest.json` 记录上游继承文件的重写状态；不要把 `LICENSE` 或未完成条目改成 `replaced`，也不要手改 `removed`。
- 测试脚本纯 Node 运行，不联网、不依赖真实浏览器（`test:e2e:ui` 除外，它用本机无头浏览器）。

## 7. 常见坑

1. **别把服务端依赖带进浏览器包**：给客户端组件导出工具函数时，检查所在模块是否 import 了 `node:sqlite` 或服务端仓储；否则 esbuild 报 `Could not resolve "node:sqlite"`。纯函数单独放模块。
2. **文件编码与换行**：用脚本改文件时写 `encoding="utf-8", newline="\n"`。不要用 PowerShell `Get-Content -Raw` + `WriteAllText`（会按 ANSI 解码并损坏非 ASCII 字符）。
3. **Electron 环境变量**：从某些宿主会话启动时可能继承 `ELECTRON_RUN_AS_NODE=1`，Electron 会退化成普通 Node 并瞬间退出。跑 `build:desktop`、`test:desktop` 或任何 Electron 冒烟前先清除该变量。
4. **生成物**：`src/generated/routes.js`、`client/styles.generated.css`、`dist/`、`release/` 由构建生成，不要提交。

## 8. Git、PR 与发布纪律

1. 未经明确指令，不要合并 PR、打 tag 或推送 tag。
2. 不要执行 `npm publish` 或随意改版本号。
3. 不要重写公共历史（`push --force`、重置 `main`、删除已合并提交）；出问题就加一个 revert 提交并说明原因。
4. 默认在分支上工作，跑完测试，展示 diff 与输出，等审阅；只有所有者明确要求时才直接推送。
5. 不要把 `dist/`、`src/generated/`、`client/styles.generated.css`、`.tmp-test/`、`.acl-recovery/` 提交进去。
6. 提交保持聚焦，信息用命令式；与近期提交语言保持一致。
7. 发布流程：先在 PR 改版本号并合并，再在合并后的 `main` 上打 `vX.Y.Z` 标签；只有推送标签才会触发 [发布工作流](.github/workflows/release.yml)（校验标签、跑测试、生成 SBOM、打 Windows 安装包并创建 Release）。

## 9. 完成前自检

- [ ] `npm test` 与 `npm run check` 通过（含 i18n、架构边界、类型）。
- [ ] 改过的界面在中英文、亮暗主题、窄屏与桌面宽度下都看过。
- [ ] 新增文案已补齐英文词条，`node scripts/check-i18n.mjs` 报告 0 missing、0 duplicates。
- [ ] 作者内容未被翻译，AI 回复跟随作者语言。
- [ ] 文档已双语同步，相对链接全部有效。
- [ ] diff 中没有生成物、密钥或私人路径。
- [ ] 把 diff 与测试结果给所有者过目后，再谈推送、合并、打标签或发布。

## 10. 许可与归属

- 当前许可条款见根目录 [LICENSE](LICENSE)；在所有者决定调整许可前，不要改动该文件，也不要改 `scripts/check.mjs` 中的许可声明校验。
- 修改或分发时请遵循根目录 LICENSE 中的条款。
