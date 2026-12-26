# ADR-0001：本地回环会话令牌鉴权与严格 CSP

- **状态**：已实施
- **关联文件**：`standalone/server.ts`、`standalone/index.html`、`standalone/theme-init.js`、`desktop/main.ts`、`desktop/preload.ts`

## 背景

易书（Yishu）独立版与 Electron 桌面版在本地 `127.0.0.1:<port>` 启动 HTTP 服务并暴露本地书稿读写、AI 代理与文件导入导出 API。若回环端口缺少会话鉴权与请求来源校验，本机其他网页或恶意脚本可通过 CSRF、`localhost` 重绑定或 XSS 注入越权访问本地作品与设置。同时，HTML 首页原先使用内联主题初始化脚本，迫使 CSP 放宽为 `'unsafe-inline'`。

## 决策

1. **每进程 CSPRNG 会话令牌**：`startLocalServer` 启动时生成 32 字节随机十六进制会话令牌（也可通过 `YANFIELD_LOCAL_TOKEN` 或 `authToken` 显式注入）。
2. **首跳 Cookie 兑换与隐藏查询参数**：访问 `/?token=<token>` 时由服务端 `302` 重定向至 `/` 并种下 `HttpOnly; SameSite=Strict; Path=/` 的 `yf_session` Cookie；浏览器侧不再保留地址栏敏感令牌。
3. **Host / Origin / Fetch Metadata 校验**：
   - 校验 HTTP `Host` 仅允许匹配当前端口的 `127.0.0.1`、`localhost` 或 `[::1]`，拒绝非回环 Host。
   - 对非 `GET`/`HEAD` 请求及受保护接口结合 `yf_session`、`x-yanfield-token`、`Sec-Fetch-Site` 与 `Origin` 进行同源校验。
4. **严格 CSP 与外部脚本**：将主题预初始化逻辑外置为 `standalone/theme-init.js`，HTTP 安全响应头移除 `script-src` 中的 `'unsafe-inline'`，收敛为 `script-src 'self'`。
5. **Electron IPC 发送方来源校验**：主进程 `yanfield:get-info` 处理器校验调用方 `senderFrame` 来自当前应用回环源后才返回运行期端口与凭据摘要，防止第三方页或未授信 frame 探测端口。

## 后果

- **正面**：阻断跨站请求伪造、DNS 重绑定与内联脚本注入风险；独立版及桌面版所有既有烟测脚本只需携带启动令牌或完成 Cookie 兑换即可正常运转。
- **代价 / 约束**：用户首次直接打开 `http://127.0.0.1:<port>/`（未带 `?token=`）时会看到“需要本地会话令牌”提示，必须通过启动打印的 `authUrl` 或桌面壳注入进入。

## 验证

- 通过 `npm run test:standalone`（含 `smoke-standalone`、`m3`–`m5.3`、`import-smoke`、`p0-recovery-roundtrip`）与 `npm run test:desktop`。
