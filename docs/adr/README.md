# 架构决策记录（ADR）

本目录记录易书（Yishu）关键架构、安全与工程治理决策，遵循轻量 ADR 约定（背景、决策、后果与验证依据）。

| 编号 | 决策 | 状态 | 说明 |
| --- | --- | --- | --- |
| [ADR-0001](./0001-local-loopback-auth-and-csp.md) | 本地回环会话令牌鉴权与严格 CSP | 已实施 | 独立版 / 桌面版认证、`Host`/`Origin` 与 `Sec-Fetch-Site` 防护、外置初始化脚本 |
| [ADR-0002](./0002-encrypted-secret-store-and-legacy-migration.md) | 加密凭据库与失效历史凭据非阻塞迁移 | 已实施 | 主密钥快照失效、遗留密文容错清理与横幅提示、便携模式凭据隔离 |
| [ADR-0003](./0003-architecture-boundaries-and-zero-cycles.md) | 全仓严格类型检查与架构依赖边界守卫 | 已实施 | `tsconfig.json` `strict: true`、`check-arch.mjs` 零环门禁与领域子模块门面 |

## 编写约定

1. 涉及安全模型、存储契约、跨端边界或长期维护结构的新增设计，应在实现同批提交中补齐一份 ADR。
2. 状态取值为：`提议中` / `已实施` / `已替代（见 ADR-XXXX）`。
3. 严禁在 ADR 中虚构代码里不存在的错误文案或指标；涉及仓库路径与脚本命令均需可实际执行验证。
