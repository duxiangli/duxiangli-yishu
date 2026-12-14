/**
 * Yanfield standalone local server (M0) + 24 小时云端中枢入口。
 *
 * Runs the same route table as the DSH plugin, but on a private HTTP server
 * with a local auth adapter instead of Harness session auth. The browser half
 * is served as static files; API stays under /yanfield so the shared client
 * API layer needs no changes.
 *
 * Model access: no Harness bridge is installed, so /api/providers/harness
 * reports no routes and the direct DeepSeek / demo providers are used.
 *
 * CLI: node dist/standalone/server.mjs
 *   YANFIELD_HOST            bind address (default 127.0.0.1)
 *   YANFIELD_PORT            port to listen on (default 4780, 0 = ephemeral)
 *   YANFIELD_ACCESS_TOKEN    remote access token (>= 16 chars, required off-loopback)
 *   YANFIELD_CORS_ORIGINS    comma separated CORS allowlist
 *   YANFIELD_TRUST_PROXY     trust X-Forwarded-* from a reverse proxy
 *   YANFIELD_DB_PATH         database file (default: system user data directory)
 *
 * 本机回环且未设置访问令牌时保持原有免登录兼容（每次启动生成一次性会话令牌）。
 * 对外监听必须配置访问令牌，否则 Fail-Closed 拒绝启动。
 *
 * The desktop shell imports startLocalServer() and runs it in-process.
 */
import { randomBytes, timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { handleHttp } from "../src/http"
import { ensureReady } from "../src/yanfield/lib/seed"
import { reconcileInterruptedRuns } from "../src/yanfield/lib/db/runtime-reconcile"
import { startBackupScheduler } from "../src/yanfield/lib/backup-schedule"
import { reconcileRecoveryJournals } from "../src/yanfield/lib/backup/recovery-reconcile"
import { mcpManager } from "../src/yanfield/lib/mcp/manager"
import {
  CLIENT_IP_HEADER,
  assertFailClosed,
  initAuthGuard,
  readAuthConfig,
  type AuthGuard,
} from "../src/yanfield/lib/server/auth"

const PREFIX = "/yanfield"
const SESSION_COOKIE = "yf_session"

const STATIC_FILES: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/theme-init.js": { file: "theme-init.js", type: "text/javascript; charset=utf-8" },
  "/icon.svg": { file: "icon.svg", type: "image/svg+xml" },
  "/cloud-fallback.html": { file: "cloud-fallback.html", type: "text/html; charset=utf-8" },
  "/cloud-fallback.js": { file: "cloud-fallback.js", type: "text/javascript; charset=utf-8" },
  // 易书品牌资源：标签页图标、iOS 主屏图标、PWA 安装清单。
  "/favicon.ico": { file: "favicon.ico", type: "image/x-icon" },
  "/favicon.png": { file: "favicon.png", type: "image/png" },
  "/apple-touch-icon.png": { file: "apple-touch-icon.png", type: "image/png" },
  "/icon-192.png": { file: "icon-192.png", type: "image/png" },
  "/icon-512.png": { file: "icon-512.png", type: "image/png" },
  "/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json; charset=utf-8" },
}

/** 桌面壳专用的云端不可达兜底页：只在本机回环模式提供，云端部署一律 404。 */
const FALLBACK_PATHS = new Set(["/cloud-fallback.html", "/cloud-fallback.js"])

function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string {
  const raw = headers[name]
  return Array.isArray(raw) ? raw[0] ?? "" : raw ?? ""
}

function tokensMatch(candidate: string, expected: string): boolean {
  if (!candidate || !expected) return false
  const left = Buffer.from(candidate, "utf8")
  const right = Buffer.from(expected, "utf8")
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

function parseHost(rawHost: string): { hostname: string; port: string } | null {
  const value = rawHost.trim()
  if (!value || /[\s/@\\]/.test(value)) return null
  try {
    const parsed = new URL(`http://${value}`)
    const hostname = parsed.hostname.toLowerCase()
    if (hostname !== "127.0.0.1" && hostname !== "localhost" && hostname !== "[::1]") return null
    return { hostname, port: parsed.port }
  } catch {
    return null
  }
}

function extractToken(headers: Record<string, string | string[] | undefined>): string {
  const headerToken = headerValue(headers, "x-yanfield-token").trim()
  if (headerToken) return headerToken
  const auth = headerValue(headers, "authorization").trim()
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim()
  const cookieHeader = headerValue(headers, "cookie")
  if (cookieHeader) {
    for (const part of cookieHeader.split(";")) {
      const idx = part.indexOf("=")
      if (idx <= 0) continue
      const key = part.slice(0, idx).trim()
      if (key === SESSION_COOKIE) return part.slice(idx + 1).trim()
    }
  }
  return ""
}

function applySecurityHeaders(res: http.ServerResponse, isHtml: boolean): void {
  res.setHeader("x-content-type-options", "nosniff")
  res.setHeader("x-frame-options", "DENY")
  res.setHeader("referrer-policy", "no-referrer")
  if (isHtml) {
    res.setHeader(
      "content-security-policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
    )
  }
}

/**
 * Local auth adapter: only loopback hosts, same-origin checks, and a per-run
 * CSPRNG session token (cookie or header) to block cross-site / local CSRF/RCE.
 */
function createLocalConnection(port: () => number, sessionToken: string) {
  return {
    requestRejection({ headers }: { headers: Record<string, string | string[] | undefined> }): number | null {
      const parsedHost = parseHost(headerValue(headers, "host"))
      if (!parsedHost) return 403
      const currentPort = String(port())
      if (parsedHost.port && parsedHost.port !== currentPort) return 403
      const origin = headerValue(headers, "origin").trim()
      if (origin) {
        const allowed = [
          `http://127.0.0.1:${currentPort}`,
          `http://localhost:${currentPort}`,
          `http://[::1]:${currentPort}`,
        ]
        if (!allowed.includes(origin.replace(/\/$/, ""))) return 403
      }
      const secFetchSite = headerValue(headers, "sec-fetch-site").trim().toLowerCase()
      if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") return 403
      if (!tokensMatch(extractToken(headers), sessionToken)) return 401
      return null
    },
  }
}

/**
 * 云端中枢鉴权适配器：访问令牌（Bearer / 签名 Cookie）+ 公开路径放行 + CORS 白名单。
 * 鉴权强度由 lib/server/auth.ts 的 Fail-Closed 门禁保证，这里不再限制回环 Host。
 */
function createCloudConnection(guard: AuthGuard) {
  return {
    requestRejection({
      headers,
      url,
    }: {
      headers: Record<string, string | string[] | undefined>
      url?: string
    }): number | null {
      return guard.authorize({ headers, pathname: url ?? "" })
    },
  }
}

/** 只有本机回环 / 私网地址才可能是「我们自己信任的反向代理」。 */
function isTrustedProxyAddress(address: string | undefined): boolean {
  if (!address) return false
  const ip = address.trim().toLowerCase().replace(/^::ffff:/, "")
  if (ip === "127.0.0.1" || ip === "::1" || ip === "localhost") return true
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)
  if (!match) return false
  const a = Number(match[1])
  const b = Number(match[2])
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

/**
 * 客户端真实 IP：只在「socket 对端本身就是可信代理」时才采信 X-Forwarded-For，
 * 且取**最右侧**非空条目 —— 最左侧由客户端任意追加，伪造它就能绕过按 IP 的登录限频。
 */
export function resolveClientIp(req: http.IncomingMessage, trustProxy: boolean): string {
  const socketAddress = req.socket?.remoteAddress ?? "unknown"
  if (!trustProxy || !isTrustedProxyAddress(socketAddress)) return socketAddress
  const forwarded = headerValue(req.headers, "x-forwarded-for")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
  return forwarded[forwarded.length - 1] || socketAddress
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, staticDir: string, entry: { file: string; type: string }): void {
  let body: Buffer
  try {
    body = fs.readFileSync(path.join(staticDir, entry.file))
  } catch {
    res.statusCode = 500
    applySecurityHeaders(res, false)
    res.setHeader("content-type", "application/json; charset=utf-8")
    res.end(JSON.stringify({ error: "独立版静态资源缺失，请先运行 npm run build:standalone" }))
    return
  }
  res.statusCode = 200
  applySecurityHeaders(res, entry.type.startsWith("text/html"))
  res.setHeader("content-type", entry.type)
  res.setHeader("cache-control", "no-store")
  res.setHeader("content-length", body.length)
  if (req.method === "HEAD") res.end()
  else res.end(body)
}

export interface LocalServerOptions {
  /** Default 4780; 0 picks an ephemeral port. */
  port?: number
  /** Directory holding index.html / app.js / icon.svg. Defaults to the bundle's own directory. */
  staticDir?: string
  /** Print the machine-readable ready line (CLI and smoke). Default true. */
  announce?: boolean
  /** Optional explicit per-run session token. */
  authToken?: string
  /**
   * 是否启用云端中枢鉴权；缺省按环境变量判定。
   * 桌面壳固定传 false：始终本机回环免登，忽略 YANFIELD_HOST / YANFIELD_ACCESS_TOKEN。
   */
  cloud?: boolean
}

export interface LocalServerHandle {
  url: string
  authUrl: string
  token: string
  port: number
  close(): Promise<void>
}

export async function startLocalServer(options: LocalServerOptions = {}): Promise<LocalServerHandle> {
  const envConfig = readAuthConfig()
  // 桌面壳显式传 cloud: false 时固定走本机回环免登路径，避免令牌模式让桌面窗口拿不到会话令牌。
  const config = options.cloud === false ? { ...envConfig, host: "127.0.0.1", accessToken: "" } : envConfig
  // Fail-Closed：对外监听必须先过门禁，拒绝启动时连数据库都不会打开。
  assertFailClosed(config)
  const guard = initAuthGuard(config)
  const cloudMode = guard.authRequired

  const requestedPort = options.port ?? config.port
  const staticDir = options.staticDir ?? path.dirname(fileURLToPath(import.meta.url))
  const sessionToken = options.authToken?.trim() || process.env.YANFIELD_LOCAL_TOKEN?.trim() || randomBytes(32).toString("hex")
  let actualPort = requestedPort
  const connection = cloudMode ? createCloudConnection(guard) : createLocalConnection(() => actualPort, sessionToken)
  const ctx = { get: (name: string) => (name === "connection" ? connection : undefined) }

  await ensureReady()
  await reconcileRecoveryJournals().catch(() => undefined)
  reconcileInterruptedRuns()

  const server = http.createServer((req, res) => {
    const parsedHost = parseHost(headerValue(req.headers, "host"))
    if (!cloudMode && (!parsedHost || (parsedHost.port && parsedHost.port !== String(actualPort)))) {
      res.statusCode = 403
      applySecurityHeaders(res, false)
      res.setHeader("content-type", "application/json; charset=utf-8")
      res.end(JSON.stringify({ error: "拒绝非本机回环 Host 访问" }))
      return
    }

    // 客户端 IP 由服务端覆盖写入，限频与审计不可被请求头伪造。
    req.headers[CLIENT_IP_HEADER] = resolveClientIp(req, config.trustProxy)

    const origin = headerValue(req.headers, "origin").trim()
    if (cloudMode && origin) {
      const cors = guard.corsHeaders(origin)
      if (cors) for (const [key, value] of Object.entries(cors)) res.setHeader(key, value)
    }
    if (cloudMode && req.method === "OPTIONS") {
      const cors = origin ? guard.corsHeaders(origin) : null
      if (!cors) {
        res.statusCode = 403
        applySecurityHeaders(res, false)
        res.setHeader("content-type", "application/json; charset=utf-8")
        res.end(JSON.stringify({ error: "跨域来源不在白名单内" }))
        return
      }
      res.statusCode = 204
      res.setHeader("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS")
      res.setHeader("access-control-allow-headers", "authorization, content-type, x-yanfield-token")
      res.setHeader("access-control-max-age", "600")
      res.end()
      return
    }

    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1")
    const pathname = parsedUrl.pathname
    if (pathname.startsWith(PREFIX)) {
      void handleHttp(ctx, req, res, PREFIX)
      return
    }
    const entry = STATIC_FILES[pathname]
    if (entry && FALLBACK_PATHS.has(pathname) && (req.method === "GET" || req.method === "HEAD")) {
      if (cloudMode) {
        res.statusCode = 404
        applySecurityHeaders(res, false)
        res.setHeader("content-type", "application/json; charset=utf-8")
        res.end(JSON.stringify({ error: "接口不存在" }))
        return
      }
      if (!tokensMatch(extractToken(req.headers), sessionToken)) {
        res.statusCode = 401
        applySecurityHeaders(res, false)
        res.setHeader("content-type", "application/json; charset=utf-8")
        res.end(JSON.stringify({ error: "需要本地会话令牌" }))
        return
      }
      serveStatic(req, res, staticDir, entry)
      return
    }
    if (entry && (req.method === "GET" || req.method === "HEAD")) {
      if (!cloudMode && (pathname === "/" || pathname === "/index.html")) {
        const queryToken = parsedUrl.searchParams.get("token") ?? ""
        if (req.method === "GET" && tokensMatch(queryToken, sessionToken)) {
          res.statusCode = 302
          applySecurityHeaders(res, false)
          res.setHeader("set-cookie", `${SESSION_COOKIE}=${sessionToken}; HttpOnly; SameSite=Strict; Path=/`)
          res.setHeader("location", "/")
          res.setHeader("cache-control", "no-store")
          res.end()
          return
        }
        if (!tokensMatch(extractToken(req.headers), sessionToken)) {
          const unauthorizedHtml = Buffer.from(
            "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\" /><title>未授权</title></head><body><h1>需要本地会话令牌</h1><p>请使用启动终端中打印的完整带令牌链接访问易书独立版。</p></body></html>",
            "utf8",
          )
          res.statusCode = 401
          applySecurityHeaders(res, true)
          res.setHeader("content-type", "text/html; charset=utf-8")
          res.setHeader("cache-control", "no-store")
          res.setHeader("content-length", unauthorizedHtml.length)
          if (req.method === "HEAD") res.end()
          else res.end(unauthorizedHtml)
          return
        }
      }
      serveStatic(req, res, staticDir, entry)
      return
    }
    res.statusCode = 404
    applySecurityHeaders(res, false)
    res.setHeader("content-type", "application/json; charset=utf-8")
    res.end(JSON.stringify({ error: "接口不存在" }))
  })

  // WHATWG fetch 会直接拒绝这些端口（bad port），客户端在 connect 之前就抛 "fetch failed"。
  // 冒烟脚本传 YANFIELD_PORT=0 让 OS 分配临时端口时偶发命中，这里换一个端口重试。
  const FETCH_BAD_PORTS = new Set<number>([
    1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
    101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161,
    179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563,
    587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061,
    6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080,
  ])
  const MAX_BAD_PORT_RETRIES = 8

  const listenOnce = () =>
    new Promise<void>((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) => {
        server.removeListener("listening", onListening)
        reject(error)
      }
      const onListening = () => {
        server.removeListener("error", onError)
        resolve()
      }
      server.once("error", onError)
      server.once("listening", onListening)
      server.listen(requestedPort, config.host)
    })

  const closeQuietly = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve())
    })

  // 用户显式指定的端口（requestedPort !== 0）不重试：冲突仍走原有报错路径。
  for (let attempt = 0; ; attempt += 1) {
    await listenOnce()
    const address = server.address()
    actualPort = typeof address === "object" && address ? address.port : requestedPort
    if (requestedPort !== 0 || !FETCH_BAD_PORTS.has(actualPort) || attempt >= MAX_BAD_PORT_RETRIES) break
    await closeQuietly()
  }
  const stopBackupScheduler = startBackupScheduler()
  const url = `http://${config.host}:${actualPort}`
  const authUrl = cloudMode ? url : `${url}/?token=${sessionToken}`
  if (options.announce !== false) {
    // Machine-readable line for scripts; no absolute user paths in logs.
    console.log(JSON.stringify({ event: "yanfield-standalone-ready", url, authUrl, token: cloudMode ? "" : sessionToken }))
    console.log(
      cloudMode
        ? `[yanfield] 易书云端中枢已启动：${url}（已启用访问令牌鉴权，请先调用 ${PREFIX}/api/auth/login 换取会话 Cookie）`
        : `[yanfield] 易书独立版已启动：${authUrl}（数据目录见「设置 → 数据」）`,
    )
  }

  return {
    url,
    authUrl,
    token: cloudMode ? "" : sessionToken,
    port: actualPort,
    close: async () => {
      stopBackupScheduler()
      await mcpManager.shutdown()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        setTimeout(() => resolve(), 3000).unref()
      })
    },
  }
}
