import { NextResponse } from "next/server";
import { ensureReady } from "./seed";
import { redactSecrets } from "./security/redact";

/** 业务错误：带 HTTP 状态码，handle() 会原样返回给客户端 */
export class ApiError extends Error {
  status: number;
  /** 可选的机器可读错误详情；只放非敏感的结构化信息。 */
  details?: unknown;
  constructor(message: string, status = 400, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export function ok<T>(data: T, init?: ResponseInit): NextResponse {
  return NextResponse.json(data, init);
}

export function bad(message: string, status = 400, details?: unknown): NextResponse {
  return NextResponse.json(
    details === undefined ? { error: message } : { error: message, details },
    { status },
  );
}

export function notFound(message = "资源不存在"): NextResponse {
  return NextResponse.json({ error: message }, { status: 404 });
}

export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  const body = await req.text().catch(() => {
    throw new ApiError("请求体不是合法 JSON", 400);
  });
  if (!body) return {} as T;
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new ApiError("请求体不是合法 JSON", 400);
  }
}

export function searchParams(req: Request): URLSearchParams {
  return new URL(req.url).searchParams;
}

/* ------------------------------------------------------------------ *
 * 错误归类：三类异常 → 客户端可见的状态码与结构
 * ------------------------------------------------------------------ */

const INVALID_ARGUMENT = "请求参数不合法";

/**
 * 参数校验失败按结构识别（`name` + `issues`），不在此处硬依赖校验库，
 * 业务层可以自由选用 schema 实现。
 */
function zodIssues(error: unknown): unknown[] | null {
  if (!error || typeof error !== "object") return null;
  const candidate = error as { name?: unknown; issues?: unknown };
  if (candidate.name !== "ZodError") return null;
  return Array.isArray(candidate.issues) ? candidate.issues : null;
}

function failureResponse(error: unknown): NextResponse {
  if (error instanceof ApiError) {
    return bad(redactSecrets(error.message), error.status, error.details);
  }
  const issues = zodIssues(error);
  if (issues) return bad(INVALID_ARGUMENT, 400, { issues });
  const readable = error instanceof Error ? error.message : "服务器内部错误";
  console.error(
    "[yanfield] route error:",
    redactSecrets(error instanceof Error ? (error.stack ?? error.message) : String(error)),
  );
  return bad(redactSecrets(readable), 500);
}

type Handler<P> = (req: Request, ctx: { params: P }) => Promise<Response> | Response;

/** 路由上下文：Next 的类型检查要求第二参必填且 `params` 为 Promise。 */
type RouteContext = { params: Promise<Record<string, string>> };

/**
 * 统一包装 Route Handler：自动 ensureReady（首次请求时初始化数据库/示例数据）、
 * 参数解析与错误处理。
 *
 * `export const GET = handle<{ id: string }>(async (req, { params }) => { ... })`
 */
export function handle<P extends Record<string, string> = Record<string, string>>(fn: Handler<P>) {
  return async (req: Request, ctx: RouteContext): Promise<Response> => {
    try {
      await ensureReady();
      const resolved = ctx?.params ? await ctx.params : ({} as Record<string, string>);
      return await fn(req, { params: resolved as P });
    } catch (error) {
      return failureResponse(error);
    }
  };
}
