import { routes } from "./generated/routes.js"
import { MAX_BACKUP_FILE } from "./yanfield/lib/backup-format"
import { redactSecrets } from "./yanfield/lib/security/redact"
import { isWorkspaceMutationLocked } from "./yanfield/lib/workspace/mutation-lock"

interface RouteModule {
  [method: string]: unknown
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const

interface NodeRequest {
  method?: string
  url?: string
  headers: Record<string, string | string[] | undefined>
  [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array>
}

interface NodeResponse {
  statusCode: number
  setHeader: (name: string, value: string | number | readonly string[]) => void
  getHeader?: (name: string) => unknown
  write: (chunk: Uint8Array) => boolean
  end: (chunk?: Uint8Array | string) => void
  on: (event: string, listener: () => void) => void
  once?: (event: string, listener: () => void) => void
  off?: (event: string, listener: () => void) => void
  headersSent?: boolean
  destroyed?: boolean
  flushHeaders?: () => void
}

interface CompiledRoute {
  pattern: string
  keys: string[]
  regex: RegExp
  score: number
  handlers: RouteModule & Record<string, unknown>
}

const compiled: CompiledRoute[] = routes
  .map((route) => {
    const keys: string[] = []
    const source = route.pattern
      .split("/")
      .map((part) => {
        if (part.startsWith(":")) {
          keys.push(part.slice(1))
          return "([^/]+)"
        }
        return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      })
      .join("/")
    const score = route.pattern.split("/").filter((part) => part && !part.startsWith(":")).length * 10 + route.pattern.length
    return { pattern: route.pattern, keys, regex: new RegExp(`^${source}$`), score, handlers: route.handlers }
  })
  .sort((a, b) => b.score - a.score)

function rejection(ctx: { get?: (name: string) => unknown }, req: NodeRequest): number | null {
  try {
    const connection = ctx.get?.("connection") as {
      requestRejection?: (input: { headers: NodeRequest["headers"]; url?: string; method?: string }) => number | null | undefined
    } | undefined
    if (!connection || typeof connection.requestRejection !== "function") return 403
    const status = connection.requestRejection({ headers: req.headers, url: req.url, method: req.method })
    return status ? status : null
  } catch {
    return 403
  }
}

/**
 * API 响应统一安全头：仅在响应尚未设置时补齐，绝不覆盖路由自己显式声明的值。
 * standalone 入口已有同名头；DSH 宿主模式下这里才是唯一出口。
 */
function applySecurityHeaders(res: NodeResponse): void {
  const setIfAbsent = (name: string, value: string) => {
    const existing = typeof res.getHeader === "function" ? res.getHeader(name) : undefined
    if (existing === undefined || existing === null || existing === "") res.setHeader(name, value)
  }
  setIfAbsent("x-content-type-options", "nosniff")
  setIfAbsent("x-frame-options", "DENY")
  setIfAbsent("referrer-policy", "no-referrer")
}

function json(res: NodeResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader("content-type", "application/json; charset=utf-8")
  res.setHeader("cache-control", "no-store")
  res.setHeader("content-length", Buffer.byteLength(text))
  applySecurityHeaders(res)
  res.end(text)
}

async function readBody(req: NodeRequest, maxBytes = 32 * 1024 * 1024): Promise<Buffer> {
  if (!req[Symbol.asyncIterator]) return Buffer.alloc(0)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Uint8Array>) {
    const buffer = Buffer.from(chunk)
    size += buffer.length
    if (size > maxBytes) {
      throw Object.assign(new Error("请求体过大"), { status: 413 })
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

function headersOf(req: NodeRequest): Headers {
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (value == null) continue
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item)
    } else {
      headers.set(key, value)
    }
  }
  return headers
}

/**
 * 恢复/回滚自身必须放行：它们正是持有工作区变更锁的一方（内部再靠 tryAcquire 互斥），
 * 在 http 层拦掉会把整个恢复流程自己锁死。
 */
const WORKSPACE_LOCK_EXEMPT = /^\/api\/(?:recovery(?:\/|$)|backup\/import$)/

/** 整库恢复/回滚期间，除恢复自身与只读请求外，一律 409，绝不让普通写入与库替换并发。 */
function workspaceMutationBlocked(method: string, pathname: string): boolean {
  if (method === "GET" || method === "HEAD") return false
  if (WORKSPACE_LOCK_EXEMPT.test(pathname)) return false
  return isWorkspaceMutationLocked()
}

function waitDrain(res: NodeResponse): Promise<void> {
  if (res.destroyed) return Promise.resolve()
  return new Promise<void>((resolve) => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      res.off?.("drain", done)
      res.off?.("close", done)
      res.off?.("error", done)
      resolve()
    }
    if (typeof res.once === "function") {
      res.once("drain", done)
      res.once("close", done)
      res.once("error", done)
    } else {
      res.on("drain", done)
      res.on("close", done)
      res.on("error", done)
    }
  })
}

async function writeWebResponse(res: NodeResponse, response: Response): Promise<void> {
  res.statusCode = response.status
  response.headers.forEach((value, key) => {
    if (key === "transfer-encoding" || key === "content-length") return
    res.setHeader(key, value)
  })
  // JSON 与 SSE 流式响应都要带安全头（SSE 尤其需要 nosniff，避免被当 HTML 嗅探渲染）
  applySecurityHeaders(res)
  if (!response.body) {
    res.end()
    return
  }
  if (typeof res.flushHeaders === "function") res.flushHeaders()
  const reader = response.body.getReader()
  const cancel = () => {
    reader.cancel().catch(() => undefined)
  }
  res.on("close", cancel)
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        if (!res.destroyed) res.end()
        return
      }
      if (res.destroyed) return
      const chunk = Buffer.from(value)
      if (!res.write(chunk)) {
        await waitDrain(res)
        if (res.destroyed) return
      }
    }
  } finally {
    res.off?.("close", cancel)
  }
}

export async function handleHttp(
  ctx: { get?: (name: string) => unknown },
  req: NodeRequest,
  res: NodeResponse,
  prefix: string,
): Promise<void> {
  const denied = rejection(ctx, req)
  if (denied) {
    json(res, denied, { error: "未授权" })
    return
  }
  const url = new URL(req.url || "/", "http://yanfield.local")
  const pathname = url.pathname.replace(new RegExp(`^${prefix}`), "") || "/"
  const method = (req.method || "GET").toUpperCase()
  if (workspaceMutationBlocked(method, pathname)) {
    json(res, 409, { error: "工作区正在恢复或回滚，暂时不能写入数据", code: "WORKSPACE_BUSY" })
    return
  }
  const match = compiled.find((route) => route.regex.test(pathname))
  if (!match) {
    json(res, 404, { error: `接口不存在：${method} ${pathname}` })
    return
  }
  const found = pathname.match(match.regex)
  const params: Record<string, string> = {}
  try {
    match.keys.forEach((key, index) => {
      params[key] = decodeURIComponent(found?.[index + 1] || "")
    })
  } catch (error) {
    if (!(error instanceof URIError)) throw error
    json(res, 400, { error: "URL 路径编码无效" })
    return
  }
  const handlers = match.handlers as Record<string, (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response> | Response>
  const handler = handlers[method]
  if (typeof handler !== "function") {
    json(res, 405, { error: `${method} 不被这个接口支持` })
    return
  }
  const controller = new AbortController()
  const onClose = () => controller.abort()
  res.on("close", onClose)
  try {
    const hasBody = method !== "GET" && method !== "HEAD"
    const body = hasBody ? await readBody(req, pathname === "/api/backup/import" ? MAX_BACKUP_FILE + 1024 * 1024 : undefined) : undefined
    const request = new Request(url, {
      method,
      headers: headersOf(req),
      body: body && body.length > 0 ? new Uint8Array(body) : undefined,
      signal: controller.signal,
    })
    const response = await handler(request, { params: Promise.resolve(params) })
    if (res.headersSent || res.destroyed) return
    await writeWebResponse(res, response)
  } catch (error) {
    if (res.headersSent || res.destroyed) return
    const status = typeof (error as { status?: number }).status === "number" ? (error as { status: number }).status : 500
    const message = redactSecrets(error instanceof Error ? error.message : "服务器内部错误")
    json(res, status, { error: message })
  } finally {
    res.off?.("close", onClose)
  }
}

void METHODS
