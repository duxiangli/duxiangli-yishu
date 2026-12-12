# 砚田 24 小时云端中枢（阶段 1：安全基座）

把桌面端同一套砚田服务以「云端中枢」形态常驻运行，手机端（Capacitor 壳）随时连回来。
本目录只放容器化与反代模板，**不改动数据库结构（SCHEMA_VERSION 保持 19）**。

## 一、快速启动

```bash
cd deploy/cloud-hub
export YANFIELD_ACCESS_TOKEN="$(openssl rand -hex 24)"   # 至少 16 位
export YANFIELD_DOMAIN="yanfield.example.com"
export YANFIELD_CORS_ORIGINS="https://yanfield.example.com"
docker compose up -d --build
```

容器内服务监听 `0.0.0.0:4780`，只通过 Caddy 暴露 80/443；数据库与资产落在 `/data` 卷。

## 二、环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `YANFIELD_HOST` | `127.0.0.1` | 监听地址。非回环地址会触发 Fail-Closed 门禁 |
| `YANFIELD_PORT` | `4780` | 监听端口，`0` 表示随机端口 |
| `YANFIELD_ACCESS_TOKEN` | 空 | 远程访问令牌，**非回环监听时必填且长度 ≥ 16** |
| `YANFIELD_CORS_ORIGINS` | 空 | 逗号分隔的跨域白名单，用于额外放行浏览器访问源。**令牌模式（云端中枢）下已默认放行原生移动壳来源** `capacitor://localhost`、`https://localhost`、`http://localhost`，无需再列出；本机回环免登模式不发任何 CORS 头 |
| `YANFIELD_TRUST_PROXY` | `false` | 置 `true` 时信任反代传入的 `X-Forwarded-*`，会话 Cookie 追加 `Secure` |
| `YANFIELD_DB_PATH` | 系统用户数据目录 | 数据库文件绝对路径 |

## 三、Fail-Closed 启动门禁

- `YANFIELD_HOST` 为 `127.0.0.1` / `::1` / `localhost` 且未设置令牌：保持本机免登录兼容（每次启动生成一次性会话令牌）。
- 其余任何监听地址：**未设置令牌或长度不足 16 位时，服务端直接拒绝启动并打印中文报错**，不会打开数据库。

## 四、鉴权与公开接口

- 启用令牌后，除 `/api/health`、`/api/auth/status`、`/api/auth/login` 外，所有 `/api/*` 都需要
  `Authorization: Bearer <token>` 或签名 `HttpOnly; SameSite=Lax; Path=/` 会话 Cookie。
- 登录：`POST /yanfield/api/auth/login`（JSON `{"token":"..."}`），同 IP 连续失败 5 次锁定 15 分钟（429）。
- 登出：`POST /yanfield/api/auth/logout`；状态：`GET /yanfield/api/auth/status` → `{ authRequired, authenticated }`。
- 静态外壳（`/`、`/app.js`）在令牌模式下不需鉴权，数据一律走受保护的 `/api/*`。
- **阶段 1 不含客户端登录界面**：目前需先用接口换取 Cookie，或由反代层做统一鉴权后再放行。

## 五、运行期保障

- SSE：所有流式响应带 `X-Accel-Buffering: no` 与 `Cache-Control: no-cache, no-transform`；Caddy 侧 `flush_interval -1`。
- 后台续跑：手机息屏导致 SSE 断流时，进行中的 Agent / 全能主编任务继续在后台跑完；
  切回前台后用 `GET /yanfield/api/ai/agent/runs/:runId` 恢复进度与审阅卡片，
  只有 `POST /yanfield/api/ai/agent/runs/:runId/cancel` 才会真正中止。
- 健康检查：`GET /yanfield/api/health`（公开，仅返回状态与 schema 版本）。

## 六、安全提醒

- 访问令牌等同数据库钥匙，请用 `openssl rand -hex 24` 之类生成并放进环境变量，不要写进镜像或仓库。
- 建议只通过 Caddy 的 HTTPS 对外提供服务，并保持 `YANFIELD_TRUST_PROXY=true`。
- `/data` 卷包含全部书稿与设定，备份与挂载权限按敏感数据对待。
