/**
 * 极简 `next/server` 替身：易书自建的 HTTP 层只需要 Route Handler 的 JSON 返回能力，
 * 这里把标准 `Response` 包一层，不引入任何 Next.js 运行时。
 */

const JSON_CONTENT_TYPE = "application/json; charset=utf-8"

/** 合并调用方 init 与 JSON 默认头：调用方显式声明的 content-type 优先。 */
function jsonInit(init?: ResponseInit): ResponseInit {
  const headers = new Headers(init?.headers)
  if (!headers.has("content-type")) headers.set("content-type", JSON_CONTENT_TYPE)
  return init ? { ...init, headers } : { headers }
}

export class NextResponse extends Response {
  static json(data: unknown, init?: ResponseInit): NextResponse {
    return new NextResponse(JSON.stringify(data), jsonInit(init))
  }
}
