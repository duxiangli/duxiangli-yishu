# 架构说明

## 一、形态总览

易书把同一套领域核心装配到四种运行形态里：本地独立 Web 服务、Electron 桌面端、云端中枢容器，以及 Android 移动壳。

| 形态 | 代码位置 | 启动方式 | 鉴权要点 |
| --- | --- | --- | --- |
| 独立 Web | `standalone/` | `node dist/standalone/server.mjs` | 回环监听 + 每次启动随机生成的会话令牌 |
| 桌面端 | `desktop/` | `electron dist/desktop/main.cjs` | 内嵌独立服务，窗口自动携带令牌 |
| 云端中枢 | `deploy/cloud-hub/` | 容器常驻 + 反向代理 | 非回环必须设置 `YANFIELD_ACCESS_TOKEN`（≥ 16 位），否则 Fail-Closed 不启动 |
| 移动端 | `mobile/` | Capacitor 壳 | 二维码配对 + 同一套前端 |

- 独立服务默认绑定 `127.0.0.1:4780`，启动日志打印的 `authUrl` 带一次性令牌；直接访问裸地址会被拒绝。
- 桌面壳在沙箱化的 `BrowserWindow` 内拉起同一服务，另外提供托盘、单实例锁、`.yanfield` 文件关联、系统钥匙串加密与可选更新检查。
- 云端中枢只是把同一服务放到非回环地址上，并强制令牌门禁；数据库与凭据仍按目录约定存放。
- 移动端仓库里只有壳工程、构建脚本与平台配置，页面与逻辑全部复用主仓。

## 二、前端外壳与 Shadow DOM

整个 React 树挂载在一个**开放的 Shadow Root** 中，样式与宿主页面彼此隔离：

1. 编译后的样式把设计变量定义在 `:host`、`.yf-app`、`.yf-portal` 上；
2. 主题切换由 `setThemeRoots([host, mount, portal])` 与 `applyTheme` 写入每个根的 `data-theme`；
3. 独立版和桌面版从 localStorage 或系统偏好读取初始主题，移动壳沿用同一设置。

几个必须注意的浏览器细节：

- **`@property` 注册**：Chrome 不会注册声明在 shadow root 里的 `@property`，而 Tailwind v4 的 `border-*`、`shadow-*`、`ring-*` 依赖 `var(--tw-*)`。入口会把样式中的 `@property` 块复制到 `document.head` 注册一次（`registerAtProperties`），否则边框与阴影会失效。
- **浮层宿主**：下拉、弹窗、toast 都渲染到 `.yf-portal`。它不是 document 的直接子层，因此浮层定位与遮罩基于宿主面板的 `getBoundingClientRect()`（`yanfieldPanelBounds()`）计算，避免 fixed 元素铺满浏览器窗口。
- **事件重定向**：document 级监听拿到的 `event.target` 会被重定向到宿主元素，所以「点击外部关闭」一律通过 `event.composedPath()` 判断（封装为 `isInsideComposedPath`）。

## 三、HTTP 与构建链

`src/yanfield/app/api/**/route.ts` 是 Next 风格路由文件（导出 `GET` / `POST` / `PATCH` / `DELETE`）。构建流程：

1. `scripts/build.mjs` 扫描路由文件，生成 `src/generated/routes.js` 路由表；
2. 用 `@tailwindcss/cli` 编译 `client/app.css`（Tailwind + 应用样式）为 `client/styles.generated.css`，并合并少量模块级 CSS；
3. `scripts/build-standalone.mjs` 以 esbuild 产出 `dist/standalone/server.mjs`（Node 侧）与 `dist/standalone/app.js`（浏览器侧），并检查离线资源约束；
4. `scripts/build-desktop.mjs` 追加 `dist/desktop/main.cjs` 与 `preload.cjs`。

运行时，`src/http.ts` 用 **Trie 路由树**（`ROUTE_TREE` + `matchRoute`）匹配 `/yanfield/api/*`，按静态段优先、参数段其次的顺序查找，再统一做令牌鉴权、错误包装、JSON 与 SSE 输出。别名 `@/` 指向 `src/yanfield/`。

## 四、数据存储

采用 SQLite（`node:sqlite`），连接层在 `src/yanfield/lib/db/`：

- `connection.ts`：进程内单例、`busy_timeout = 5000`、WAL、SAVEPOINT 可重入事务、版本升级与查询助手；
- `schema.ts`：基础表结构；`migrations.ts`：版本化迁移（当前 `SCHEMA_VERSION = 19`），升级前自动留存快照；
- `backup*.ts`：整库备份的校验、表清单与引述重映射。

数据库默认位于用户数据目录下的 `Yanfield/yanfield.db`，可用 `YANFIELD_DB_PATH` 覆盖。

**两类目录不要混淆**：

| 位置 | 内容 | 约定 |
| --- | --- | --- |
| 用户数据目录的 `Yanfield/` | 书稿库 + 加密凭据库 | `设置 → 数据` 展示真实路径；备份迁移以它为准 |
| 桌面壳固定的 `userData` 目录 | 桌面偏好与系统加密密钥 | `desktop/main.ts` 用 `app.setName` + `app.setPath("userData", …)` 钉住，**不得改名、迁移或手动删除** |

核心数据表：

| 表 | 作用 |
| --- | --- |
| `novels` / `volumes` / `chapters` | 作品、卷、章（正文为 HTML） |
| `novel_outlines` / `volume_outlines` / `chapter_blueprints` | 三级大纲与章纲 |
| `characters` / `world_settings` / `foreshadows` | 资料卡与伏笔 |
| `story_archives` | 故事档案的摘要、状态、变动、时间线与冲突 |
| `chat_sessions` / `chat_messages` | AI 会话与消息 |
| `agent_runs` | 多步任务运行记录、候选改动与状态 |
| `providers` / `app_settings` / `prompt_presets` | 模型服务、设置、提示词预设 |
| `ai_logs` / `word_snapshots` / `writing_daily` | 用量日志、字数快照、每日净增（UTC 日界） |
| `memes` / `meme_subscriptions` / `meme_usages` | 梗库、订阅与出场轨迹（含四维坐标与发酵阶段） |

记忆引擎在主库之外按作品派生独立数据库：`books/<novelId>/memory.db`，保存角色、关系、事件抽取结果；抽取可重放，删掉后可冷重建。数据库是唯一事实来源，前端不保留草稿副本，AI 审阅状态从服务端的 run 记录恢复。

## 五、AI 改稿链路

```
作者消息
  → POST /yanfield/api/ai/agent（SSE）
  → runAgent 工具循环
       ├─ 只读检索：大纲 / 资料 / 前文 / 档案
       ├─ propose_*：正文补丁或资料补丁 → pending 候选
       └─ 轮次、预算、失败重试保护
  → 前端流式展示思考、步骤与候选
  → 作者在正文或面板逐段审阅：保留 / 还原
  → 显式确认 → 服务端校验版本并事务写入
  → 可撤回（op:"undo"）
```

写作请求的序列化顺序是「稳定资料在前、当前正文与临时任务在后」，并去除重复正文，以提升前缀缓存命中率。Agent V2 与全能主编在同一循环上叠加多阶段编排，跨阶段共享 300k token 预算，超额阶段自动跳过并如实记录。

## 六、边界与安全约束

- **五协议网关**：`lib/ai/providers/` 提供 `openai-chat`、`openai-responses`、`anthropic`、`gemini`、`ollama` 适配器；`router.ts` 统一路由，`gateway-timeouts.ts` 统一超时口径，`security.ts` 做 SSRF 防护。浏览器不接触凭据，也不直连模型服务。
- **凭据独立性**：API Key 存在 `secrets.enc.json`（OS 钥匙串或 AES-256-GCM 主密钥），不写进书稿数据库或普通备份。
- **合并安全**：`lib/sync/` 是 diff3 三路合并；同段落冲突给出合并预览并保留两端，不静默覆盖。
- **隐私**：不采集遥测、不上传书稿；只有作者真实发起 AI 请求时，相关上下文才发给所选的模型服务。
- **部署与迭代**：服务端改动需重启服务进程，浏览器侧改动刷新即可（静态资源 URL 带内容哈希）。

更多决策背景见 [架构决策记录](adr/README.md)，桌面端细节见 [桌面版说明](desktop.md)。
