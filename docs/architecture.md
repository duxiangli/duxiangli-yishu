# 架构说明

## 一、总体形态

易书是本地优先的长篇写作台，一套领域核心支撑四种运行形态：

```
src/yanfield/            写作台本体源码（React + 领域逻辑 + SQLite 访问）
├── standalone/          本地独立 Web 服务：回环监听 + 每次启动的一次性会话令牌
├── desktop/             Electron 桌面壳：内置同一个本地服务
├── deploy/cloud-hub/    云端中枢：容器化常驻 + Fail-Closed 令牌门禁
└── mobile/              Capacitor 安卓壳：复用同一套前端，二维码配对
```

- **独立 Web**：`standalone/server.ts` 在 `127.0.0.1`（默认 `4780`）上提供静态外壳与 `/yanfield/api/*`；启动时打印的 `authUrl` 带一次性令牌，裸地址会被拒。
- **桌面壳**：`desktop/main.ts` 在沙箱 `BrowserWindow` 里拉起同一个服务，窗口自动带上令牌；另有托盘、单实例锁、`.yanfield` 文件关联、钥匙串加密与可选更新检查。
- **云端中枢**：同一服务监听非回环地址，必须配置 `YANFIELD_ACCESS_TOKEN`（≥ 16 位），否则 Fail-Closed 拒绝启动且不打开数据库。
- **移动端**：`mobile/` 只放壳工程与构建脚本，界面与逻辑全部复用主仓。

## 二、为什么用 Shadow DOM

整棵 React 树挂在一颗开放的 shadow root 里，把样式世界与宿主页面隔开，也让「主题」变成可控的一层：

1. `styles.generated.css` 里所有设计 token 定义在 `:host, .yf-app, .yf-portal` 上；
2. 主题由 `setThemeRoots([host, mount, portal])` + `applyTheme` 写到每个根节点的 `data-theme`；
3. 独立版与桌面版从 localStorage / 系统偏好读取主题；移动壳跟随同一套设置。

**一个已知的浏览器行为**：Chrome 不注册声明在 shadow root 里的 `@property`。Tailwind v4 的 `border-*`、`shadow-*`、`ring-*` 工具类都写成 `var(--tw-*)` 且没有回退值，因此入口会把 CSS 里的 `@property` 块整体复制到 `document.head` 注册一次（`registerAtProperties`），shadow 内的工具类才能正常取值。否则所有边框和阴影都会消失。

下拉菜单、弹窗、toast 等浮层通过 `yanfieldPortal()` 渲染到 `.yf-portal`（shadow 内的 fixed 容器）。由于它不在 `document` 顶层，浮层的定位与遮罩要用「面板宿主元素」的 `getBoundingClientRect()` 计算（`yanfieldPanelBounds()`），否则 fixed 元素会铺满整个窗口。

Shadow DOM 还会让 `event.target` 在 document 级监听里被重定向到宿主元素，导致「点击外部关闭」把弹层内的点击误判为外部。相关组件统一改用 `event.composedPath()` 判断（`isInsideComposedPath`）。

## 三、路由与构建

`src/yanfield/app/api/**/route.ts` 是 Next.js 风格的路由文件（导出 `GET` / `POST` / `PATCH` / `DELETE`）。构建脚本 `scripts/build.mjs` 会：

1. 扫描这些文件，生成 `src/generated/routes.js`（一张 `路径 → handler` 表）；
2. 用 `@tailwindcss/cli` 把 `client/app.css`（Tailwind + 写作台的 globals.css）编译成 `client/styles.generated.css`，并追加少量 module CSS；
3. 别名 `@/` 指向 `src/yanfield/`，供写作台与各入口导入业务模块。

`scripts/build-standalone.mjs` 再用 esbuild 打出 `dist/standalone/server.mjs`（Node）与 `dist/standalone/app.js`（浏览器），并过一遍离线资源门禁（产物里不允许出现外链资源与禁用 CDN 域名）。`scripts/build-desktop.mjs` 追加 `dist/desktop/main.cjs` 与 `preload.cjs`。

`src/http.ts` 把 `/yanfield/api/*` 映射到生成的表，并统一处理鉴权、错误包装与 SSE 输出。

## 四、数据

SQLite（`node:sqlite`，WAL + SAVEPOINT），默认位于用户数据目录的 `Yanfield/yanfield.db`；可用 `YANFIELD_DB_PATH` 覆盖。`SCHEMA_VERSION = 19`。

**两个数据目录不要混淆**：

| 目录 | 内容 | 说明 |
| --- | --- | --- |
| 用户数据目录的 `Yanfield/` | 书稿库与加密凭据库 | `设置 → 数据` 显示实际路径 |
| `%APPDATA%\dsh-yanfield` | 桌面偏好与 DPAPI 密钥 | `desktop/main.ts` 用 `app.setName` + `app.setPath("userData", …)` 钉死，**不得改名或迁移** |

主要表：

| 表 | 内容 |
| --- | --- |
| `novels` / `volumes` / `chapters` | 作品、卷、章节（正文为 HTML） |
| `novel_outlines` / `volume_outlines` / `chapter_blueprints` | 三级大纲与章纲 |
| `characters` / `world_settings` / `foreshadows` | 资料卡 |
| `story_archives` | 故事档案（摘要、状态、变动、时间线、冲突） |
| `chat_sessions` / `chat_messages` | AI 会话与消息 |
| `agent_runs`（及 changes 载荷） | 多步任务的运行记录、候选改动与状态 |
| `providers` / `app_settings` / `prompt_presets` | 模型服务、设置、提示词预设 |
| `ai_logs` / `word_snapshots` | 用量日志、全局字数快照 |
| `writing_daily` | 作品级每日正文净变化；UTC 日界、备份随作品迁移 |
| `memes` / `meme_subscriptions` / `meme_usages` | 梗库、分类订阅与出场轨迹；v19 起 `memes` 带四维坐标与发酵阶段，`meme_usages` 带场景摘要、关联角色与物理锚点（扩展列全部可空，旧记录原样兼容） |

**记忆引擎**在主库之外按作品派生独立 SQLite：`books/<novelId>/memory.db`，保存角色 / 关系 / 事件的抽取结果；抽取可重放，删除后可冷重建。

数据库是唯一事实来源；前端不存草稿副本（AI 审阅状态由服务端的 run 记录恢复）。

## 五、一次 AI 改稿的流程

```
用户消息
  → POST /yanfield/api/ai/agent（SSE）
  → runAgent 决策循环
      ├─ 读取资料（只读，按需）
      ├─ propose_changes（正文 diff / 资料补丁，落到 pending 候选）
      └─ 轮次/预算/失败次数保护
  → 前端流式渲染执行过程与候选
  → 正文区打开审阅：逐段 保留 / 还原
  → 确认 → POST /yanfield/api/ai/agent/:id/apply（服务端校验版本 + 事务写入）
  → 可撤回（op:"undo"）
```

AI 的写作请求采用「稳定资料在前、当前正文与临时任务在后」的序列化顺序，重复正文会被去掉，以提高前缀缓存命中率。

Agent V2 与全能主编模式在同一套循环上叠加多阶段编排：跨阶段共享 300k token 预算，超预算的阶段自动跳过并如实记录。

## 六、边界与约束

- **5 协议 AI 网关**：`src/yanfield/lib/ai/providers/` 下有 OpenAI Chat、OpenAI Responses、Anthropic、Gemini、Ollama 五个适配器，以及各自的兼容接口；`router.ts` 统一路由，`gateway-timeouts.ts` 统一超时与错误口径，`security.ts` 负责 SSRF 防护。浏览器侧不接触凭据、不直连任何模型服务。
- **凭据**：API Key 存放在独立加密凭据库 `secrets.enc.json`（OS 钥匙串或本地 AES-256-GCM 主密钥），不进入书稿数据库或普通备份。
- **同步**：`src/yanfield/lib/sync/` 是 diff3 三路合并引擎；同段落冲突给出合并预览并保留两端，不静默覆盖。
- 不采集遥测，不上传书稿；只有你实际发起 AI 请求时，相关上下文才会发给你选择的模型服务。
- 服务端改动需要重启服务进程，浏览器侧改动刷新即可（资源 URL 带内容哈希）。
- 关键安全与工程演进决策详见 [架构决策记录（ADR）](./adr/README.md)。
