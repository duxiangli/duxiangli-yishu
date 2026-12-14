import { routes } from "./generated/routes.js"
import { MAX_BACKUP_FILE } from "./yanfield/lib/backup-format"
import { redactSecrets } from "./yanfield/lib/security/redact"
import { isWorkspaceMutationLocked } from "./yanfield/lib/workspace/mutation-lock"

/**
 * 本地 HTTP 分发内核（洁净室重写版）。
 *
 * 结构：路由编译成分段树（静态段与参数段分离，静态优先、逐段下钻），
 * 请求体限流、响应泵、安全响应头与错误出口各自独立，互不渗透。
 */

/** 全局请求体上限；备份导入按 `IMPORT_BODY_ALLOWANCE` 额外放宽。 */
export const MAX_REQUEST_BODY_BYTES = 32 * 1024 * 1024

type RouteHandler = (
  request: Request,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response> | Response

interface RouteDefinition {
  pattern: string
  handlers: Record<string, unknown>
}

interface RequestStream {
  [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array>
  resume?: () => void
}

interface IncomingMessageLike extends RequestStream {
  method?: string
  url?: string
  headers: Record<string, string | string[] | undefined>
}

interface ServerResponseLike {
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

interface ConnectionContext {
  get?: (name: string) => unknown
}

/* ------------------------------------------------------------------ *
 * 路由：分段树
 * ------------------------------------------------------------------ */

interface RouteParamBranch {
  readonly name: string
  readonly node: RouteNode
}

interface RouteNode {
  readonly statics: Map<string, RouteNode>
  /**
   * 同层可以有多个不同名的参数分支（如 `/api/items/:id/meta` 与
   * `/api/items/:slug/preview`）。只看单个分支会让后注册者静默覆盖先注册者，
   * 命中顺序按注册顺序回溯，先命中的胜出。
   */
  readonly params: RouteParamBranch[]
  handlers: Record<string, unknown> | null
}

const createNode = (): RouteNode => ({ statics: new Map(), params: [], handlers: null })

/** 只拆一次：`"/api/x/:id"` → `["api", "x", ":id"]`；根路径得到空数组。 */
function segmentsOf(routePath: string): string[] {
  const trimmed = routePath.startsWith("/") ? routePath.slice(1) : routePath
  return trimmed === "" ? [] : trimmed.split("/")
}

function paramBranch(node: RouteNode, name: string): RouteNode {
  const existing = node.params.find((branch) => branch.name === name)
  if (existing) return existing.node
  const created: RouteParamBranch = { name, node: createNode() }
  node.params.push(created)
  return created.node
}

function insertRoute(root: RouteNode, definition: RouteDefinition): void {
  let node = root
  for (const segment of segmentsOf(definition.pattern)) {
    node = segment.startsWith(":") ? paramBranch(node, segment.slice(1)) : staticChild(node, segment)
  }
  node.handlers = definition.handlers
}

function staticChild(node: RouteNode, segment: string): RouteNode {
  let next = node.statics.get(segment)
  if (!next) {
    next = createNode()
    node.statics.set(segment, next)
  }
  return next
}

function compileRouteTree(definitions: readonly RouteDefinition[]): RouteNode {
  const root = createNode()
  for (const definition of definitions) insertRoute(root, definition)
  return root
}

interface RouteMatch {
  handlers: Record<string, unknown>
  captured: Array<{ name: string; raw: string }>
}

/**
 * 逐段下钻：同层优先静态段，再按注册顺序尝试每个参数分支并回溯；
 * 参数段至少吞一个字符，因此 `/api/x/` 不会退化成命中 `/api/:id`。
 */
function matchRoute(node: RouteNode, segments: readonly string[], index: number, captured: RouteMatch["captured"]): RouteMatch | null {
  if (index === segments.length) {
    return node.handlers ? { handlers: node.handlers, captured } : null
  }
  const segment = segments[index]
  if (segment === "") return null

  const statics = node.statics.get(segment)
  if (statics) {
    const hit = matchRoute(statics, segments, index + 1, captured)
    if (hit) return hit
  }
  for (const branch of node.params) {
    captured.push({ name: branch.name, raw: segment })
    const hit = matchRoute(branch.node, segments, index + 1, captured)
    if (hit) return hit
    captured.pop()
  }
  return null
}

const ROUTE_TREE = compileRouteTree(routes as readonly RouteDefinition[])

function stripPrefix(pathname: string, prefix: string): string {
  if (!prefix || !pathname.startsWith(prefix)) return pathname || "/"
  return pathname.slice(prefix.length) || "/"
}

/* ------------------------------------------------------------------ *
 * 响应：安全头 / JSON / 错误出口
 * ------------------------------------------------------------------ */

const SECURITY_DEFAULTS: ReadonlyArray<readonly [string, string]> = [
  ["x-content-type-options", "nosniff"],
  ["x-frame-options", "DENY"],
  ["referrer-policy", "no-referrer"],
]

function hasHeader(res: ServerResponseLike, name: string): boolean {
  if (typeof res.getHeader !== "function") return false
  const value = res.getHeader(name)
  return value !== undefined && value !== null && value !== ""
}

/** 只补缺口，绝不覆盖处理器自己声明过的值（Cloud Hub 的 Caddy 前置层也依赖这一点）。 */
function withSecurityDefaults(res: ServerResponseLike): void {
  for (const [name, value] of SECURITY_DEFAULTS) {
    if (!hasHeader(res, name)) res.setHeader(name, value)
  }
}

function sendJson(res: ServerResponseLike, status: number, payload: unknown): void {
  const text = JSON.stringify(payload)
  res.statusCode = status
  res.setHeader("content-type", "application/json; charset=utf-8")
  res.setHeader("cache-control", "no-store")
  res.setHeader("content-length", Buffer.byteLength(text))
  withSecurityDefaults(res)
  res.end(text)
}

/** 未捕获异常统一出口：状态码可透传，文案必过脱敏。 */
function sendFailure(res: ServerResponseLike, error: unknown): void {
  const status = typeof (error as { status?: number })?.status === "number" ? (error as { status: number }).status : 500
  const message = redactSecrets(error instanceof Error ? error.message : "服务器内部错误")
  sendJson(res, status, { error: message })
}

/* ------------------------------------------------------------------ *
 * 请求：限流读取
 * ------------------------------------------------------------------ */

class PayloadTooLargeError extends Error {
  readonly status = 413
  constructor() {
    super("请求体过大")
  }
}

/** `/api/backup/import` 收的是整包备份，配额要为 `MAX_BACKUP_FILE` 之外的信封字段留余量。 */
function bodyBudgetFor(pathname: string): number {
  return pathname === "/api/backup/import" ? MAX_BACKUP_FILE + 1024 * 1024 : MAX_REQUEST_BODY_BYTES
}

async function readRequestBytes(stream: RequestStream, budget: number): Promise<Buffer | null> {
  const iterate = stream[Symbol.asyncIterator]
  if (typeof iterate !== "function") return null
  const collected: Buffer[] = []
  let total = 0
  for await (const piece of stream as AsyncIterable<Uint8Array>) {
    const chunk = Buffer.from(piece)
    total += chunk.length
    if (total > budget) throw new PayloadTooLargeError()
    collected.push(chunk)
  }
  return collected.length === 1 ? collected[0] : Buffer.concat(collected)
}

function toHeaders(headers: Record<string, string | string[] | undefined>): Headers {
  const result = new Headers()
  for (const key of Object.keys(headers)) {
    const value = headers[key]
    if (value == null) continue
    if (Array.isArray(value)) {
      for (const entry of value) result.append(key, entry)
      continue
    }
    result.set(key, value)
  }
  return result
}

/* ------------------------------------------------------------------ *
 * 响应泵：Web 流 → Node 响应
 * ------------------------------------------------------------------ */

const HOP_BY_HOP = new Set(["transfer-encoding", "content-length"])

/** 等写缓冲回落；`close` / `error` 同样结束等待，避免悬挂。 */
function nextFlush(res: ServerResponseLike): Promise<void> {
  if (res.destroyed) return Promise.resolve()
  return new Promise<void>((resolve) => {
    let released = false
    const release = () => {
      if (released) return
      released = true
      res.off?.("drain", release)
      res.off?.("close", release)
      res.off?.("error", release)
      resolve()
    }
    if (typeof res.once === "function") {
      res.once("drain", release)
      res.once("close", release)
      res.once("error", release)
      return
    }
    res.on("drain", release)
    res.on("close", release)
    res.on("error", release)
  })
}

async function pumpBody(res: ServerResponseLike, body: ReadableStream<Uint8Array>): Promise<void> {
  const reader = body.getReader()
  const abort = () => {
    reader.cancel().catch(() => undefined)
  }
  res.on("close", abort)
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        if (!res.destroyed) res.end()
        return
      }
      if (res.destroyed) return
      if (!res.write(Buffer.from(value))) {
        await nextFlush(res)
        if (res.destroyed) return
      }
    }
  } finally {
    res.off?.("close", abort)
  }
}

async function relayResponse(res: ServerResponseLike, response: Response): Promise<void> {
  res.statusCode = response.status
  response.headers.forEach((value, key) => {
    if (HOP_BY_HOP.has(key.toLowerCase())) return
    res.setHeader(key, value)
  })
  withSecurityDefaults(res)
  if (!response.body) {
    res.end()
    return
  }
  if (typeof res.flushHeaders === "function") res.flushHeaders()
  await pumpBody(res, response.body)
}

/* ------------------------------------------------------------------ *
 * 鉴权拒绝与工作区锁
 * ------------------------------------------------------------------ */

/**
 * 恢复 / 回滚自身必须放行：它们正是持有工作区变更锁的一方（内部再靠 tryAcquire 互斥），
 * 在分发层拦掉会把整个恢复流程自己锁死。
 */
const WORKSPACE_LOCK_EXEMPT = /^\/api\/(?:recovery(?:\/|$)|backup\/import$)/

function resolveRejection(ctx: ConnectionContext, req: IncomingMessageLike): number | null {
  try {
    const connection = ctx.get?.("connection") as
      | {
          requestRejection?: (input: {
            headers: IncomingMessageLike["headers"]
            url?: string
            method?: string
          }) => number | null | undefined
        }
      | undefined
    if (!connection || typeof connection.requestRejection !== "function") return 403
    return connection.requestRejection({ headers: req.headers, url: req.url, method: req.method }) || null
  } catch {
    return 403
  }
}

function workspaceWritesBlocked(method: string, pathname: string): boolean {
  if (method === "GET" || method === "HEAD") return false
  if (WORKSPACE_LOCK_EXEMPT.test(pathname)) return false
  return isWorkspaceMutationLocked()
}

/* ------------------------------------------------------------------ *
 * 分发
 * ------------------------------------------------------------------ */

function decodeParams(captured: RouteMatch["captured"]): Record<string, string> | null {
  const params: Record<string, string> = {}
  for (const { name, raw } of captured) {
    try {
      params[name] = decodeURIComponent(raw)
    } catch (error) {
      if (!(error instanceof URIError)) throw error
      return null
    }
  }
  return params
}

export async function handleHttp(
  ctx: ConnectionContext,
  req: IncomingMessageLike,
  res: ServerResponseLike,
  prefix: string,
): Promise<void> {
  const rejected = resolveRejection(ctx, req)
  if (rejected) {
    sendJson(res, rejected, { error: "未授权" })
    return
  }

  const url = new URL(req.url || "/", "http://yanfield.local")
  const pathname = stripPrefix(url.pathname, prefix)
  const method = (req.method || "GET").toUpperCase()

  if (workspaceWritesBlocked(method, pathname)) {
    sendJson(res, 409, { error: "工作区正在恢复或回滚，暂时不能写入数据", code: "WORKSPACE_BUSY" })
    return
  }

  const match = matchRoute(ROUTE_TREE, segmentsOf(pathname), 0, [])
  if (!match) {
    sendJson(res, 404, { error: `接口不存在：${method} ${pathname}` })
    return
  }

  const params = decodeParams(match.captured)
  if (!params) {
    sendJson(res, 400, { error: "URL 路径编码无效" })
    return
  }

  const handler = match.handlers[method]
  if (typeof handler !== "function") {
    sendJson(res, 405, { error: `${method} 不被这个接口支持` })
    return
  }

  const abortController = new AbortController()
  const onClientGone = () => abortController.abort()
  res.on("close", onClientGone)
  try {
    const budget = bodyBudgetFor(pathname)
    const bytes = method === "GET" || method === "HEAD" ? null : await readRequestBytes(req, budget)
    const request = new Request(url, {
      method,
      headers: toHeaders(req.headers),
      body: bytes && bytes.length > 0 ? new Uint8Array(bytes) : undefined,
      signal: abortController.signal,
    })
    const response = await (handler as RouteHandler)(request, { params: Promise.resolve(params) })
    if (res.headersSent || res.destroyed) return
    await relayResponse(res, response)
  } catch (error) {
    if (res.headersSent || res.destroyed) return
    sendFailure(res, error)
  } finally {
    res.off?.("close", onClientGone)
  }
}
