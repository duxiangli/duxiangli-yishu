<p align="center"><img src="assets/brand/icon-512.png" width="88" alt="易书 Yishu"></p>

# 易书 Yishu

**本地优先的长篇小说写作台** —— Windows 桌面端（Electron）、本地独立 Web / Docker 云端中枢（Cloud Hub）、Android 移动端（Capacitor）。

书稿留在本机，模型用你自己配置的接口，AI 的每一处改动都由你逐段审阅。

[快速启动](#快速启动) · [核心能力](#核心能力) · [多端协同](#多端协同) · [数据与备份](#数据与备份) · [开发](#开发) · [许可](#许可) · [English](README.en.md)

> [!NOTE]
> 易书还在打磨中，界面与行为会继续调整。遇到问题、有想法，欢迎在 [Issues](https://github.com/duxiangli/duxiangli-yishu/issues/new/choose) 里说——用「Bug 报告 / 功能建议」模板带上环境与复现步骤会快很多；也欢迎直接提 PR。

## 快速启动

需要 Node.js ≥ 22.19。

```bash
npm ci
npm run build:standalone
npm run start:standalone
```

启动后终端会打印一条**带令牌的链接**（形如 `http://127.0.0.1:4780/?token=…`）。**必须用这条链接打开**——直接访问裸地址 `http://127.0.0.1:4780` 会因为缺少一次性会话令牌被拒绝。令牌每次启动随机生成。

默认端口 `4780`；被占用时用 `YANFIELD_PORT` 换一个端口。

桌面端：

```bash
npm run build:desktop
npm run start:desktop
```

桌面壳内置同一个本地服务，窗口自动带上令牌，不需要手动粘贴链接。

常用开发检查：

```bash
npm run check          # 清单 / i18n / 架构边界 / typecheck
npm test               # 单元测试 + 构建 + 自检 + 独立版冒烟
npm run test:audit     # 安全审计回归
npm run test:standalone
npm run test:desktop
```

## 核心能力

### 写作台

- **作品 / 卷 / 章三级结构**，三栏布局（目录 · 正文 · AI 助手）；章节树显示字数与状态，支持拖拽排序。
- **正文自动保存**（延迟可调）+ 手动保存；字数、段落、阅读时间实时统计；写作目标与每日字数。
- **章节版本历史**：保存快照、预览旧稿，恢复正文前自动留存当前版本。
- **宣纸 / 夜航双主题**；排版可调（衬线 / 黑体、字号、字重、行高、字间距、段落间距、页边距、最大行宽）；专注模式、打字机模式。
- **资料随写随查**：总纲 / 卷纲 / 章纲三级大纲、角色卡、世界观、伏笔、故事档案，都在左栏，浮窗就地编辑，不离开正文。
- **导入 / 导出**：六种文稿格式导入（TXT、Markdown、DOCX、EPUB、ZIP、GZ，自动识别编码、拆卷拆章，预览勾选后新建或追加）；整书或指定章节的 **EPUB 3 导出**。

### AI 网关与凭据

- **5 协议 AI 网关**：OpenAI Chat、OpenAI Responses、Anthropic、Gemini、Ollama，以及各自的兼容接口；统一路由、统一超时与错误口径。
- **独立加密凭据库**：API Key 存放在 `secrets.enc.json`，由操作系统钥匙串（Windows DPAPI / macOS Keychain）或本地 AES-256-GCM 主密钥加密，**从不进入书稿数据库或普通备份**。
- **Agent V2 与全能主编多阶段编排**：读资料 → 多步工具循环 → 产出待审阅改动；主编模式跨阶段共享 300k token 预算，超预算的阶段自动跳过并如实记录。
- **确定性记忆引擎**：每部作品独立派生 `books/<novelId>/memory.db`，角色 / 关系 / 事件抽取可重放、可冷重建。
- **防剧透与 AI 可见性边界**：设定在揭示章节前默认对 AI 隐藏；关闭「AI 可见性」后即使 `@` 引用也读不到。
- **逐段 diff 审阅**：正文改动在正文区逐段对比（绿色新增 / 红色删除），你决定保留哪几段，确认后才写进书稿；资料改动按字段对比。
- **只读 MCP 参考工具**：可接入明确信任的本机 stdio 工具；外部内容一律按不可信资料包封（stdio 不是安全沙箱）。

### 创作工具箱

- **剧情沙盘 / 编剧圆桌 / 双文风竞技场**：临时比较多条剧情分支或两种文风，作者显式保存或送入审阅后才继续，不自动改稿。
- **梗库（默认关闭）**：本书梗库与通用技法库双视图、四维坐标、发酵追踪与防雷自检；新闻与热搜抓取已永久下线，存量噪音可预检并软删。
- **写作统计**：按作品 / 日期的写作趋势、连续日与目标达成，CSV / JSON 导出（CSV 已做公式注入防护）。

## 多端协同

- **云端中枢（Cloud Hub）**：把同一套易书服务以容器形态常驻运行，手机端随时连回来。部署模板见 [deploy/cloud-hub/README.md](deploy/cloud-hub/README.md)。
- **桌面后台双向同步**：基于 diff3 的三路合并引擎，冲突不自动覆盖——同段落冲突会给出合并预览并保留两端。
- **Android 移动端**：Capacitor 壳复用同一套前端；支持离线草稿、断线续接与**二维码配对**。构建与配对说明见 [mobile/README.md](mobile/README.md)。

## 数据与备份

- **SQLite（`node:sqlite`，WAL + SAVEPOINT）** 存作品、资料、对话、AI 运行记录与设置。
- **双数据目录**：
  - 书稿库与密钥在用户数据目录的 `Yanfield/`（`设置 → 数据` 会显示实际路径，可一键打开所在文件夹）；
  - 桌面端的偏好设置与 DPAPI 密钥落在 `%APPDATA%\dsh-yanfield`——这个目录由桌面壳钉死，改名或迁移会打断本机书稿库与密钥，**不要手动移动**。
- **`.yanfield` 整库备份**：可选择作品或整库导出；整库导出默认省略模型服务 API Key，勾选「加密备份并包含模型服务 API Key」才会带走密钥。
- **三阶段原子回滚**：整库恢复走 Recovery Journal + 工作区变更锁，恢复前自动保存 `yanfield-before-restore-*.db` 快照；导入失败会整体回滚，不留半截数据。
- 用环境变量 `YANFIELD_DB_PATH` 可指定数据库文件。
- 卸载不会删除书稿。

## 开发

```bash
npm ci
npm run check
npm test
```

| 路径 | 说明 |
| --- | --- |
| `src/yanfield/` | 写作台本体：`app/`（页面与 API 路由）、`components/`（UI）、`lib/`（领域逻辑） |
| `src/yanfield/lib/ai/` | Agent 循环、提示词、5 协议 provider、网关超时与安全 |
| `src/yanfield/lib/memory/` | 确定性记忆引擎（`books/<novelId>/memory.db`） |
| `src/yanfield/lib/sync/` | diff3 三路合并同步引擎 |
| `standalone/` | 本地独立服务（回环 + 一次性会话令牌）与 Web 入口 |
| `desktop/` | Electron 桌面壳（托盘、单实例、`.yanfield` 文件关联、钥匙串加密、更新通道） |
| `mobile/` | Capacitor 安卓壳与构建脚本 |
| `deploy/cloud-hub/` | 云端中枢的容器化与反代模板 |
| `scripts/` | 构建、自检与全部测试 / 冒烟脚本 |
| `docs/` | 中文文档；`docs/en/` 为英文文档；`docs/adr/` 为架构决策记录 |

测试脚本全景：

| 命令 | 覆盖 |
| --- | --- |
| `npm test` | 单元测试 + 构建 + `check.mjs` + 独立版冒烟 |
| `npm run test:p0` | 锁、恢复日志 / 事务、试读包、凭据库、导入 |
| `npm run test:audit` | 三批安全审计回归 |
| `npm run test:memory` | 记忆引擎、弧线压缩、上下文评估、冷重建 |
| `npm run test:sync` | 同步合并与桌面同步 |
| `npm run test:extended` | Agent V2、多 provider、ZIP AI、梗库、移动端阶段、PBT |
| `npm run test:e2e:ui` | 设置页与梗库的真实浏览器 E2E |
| `npm run test:standalone` | 独立版完整回归（M3–M5.3、导入、恢复、离线） |
| `npm run test:desktop` | 桌面构建 + Electron 冒烟 |

文档索引：[架构](docs/architecture.md) · [功能](docs/features.md) · [AI 与费用](docs/ai-and-cost.md) · [桌面端](docs/desktop.md) · [开发](docs/development.md) · [常见问题](docs/faq.md) · [架构决策记录](docs/adr/README.md)

English docs: [README.en.md](README.en.md) · [docs/en/](docs/en/features.md)

## 许可

[PolyForm Noncommercial 1.0.0](LICENSE)：可以自用、学习、修改和分享，**不得商用**。用它写出来的小说，版权归作者。

本项目基于 [砚田 Yanfield](https://github.com/ZzimaR/Yanfield) 改造为易书（Yishu）多端版本，许可文件完整保留上游要求的声明：

> Required Notice: Copyright ZzimaR (https://github.com/ZzimaR/Yanfield)

感谢上游 [ZzimaR/Yanfield](https://github.com/ZzimaR/Yanfield) 打下的界面与领域逻辑基础。
