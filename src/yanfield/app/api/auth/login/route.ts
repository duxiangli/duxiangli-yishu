import { NextResponse } from "next/server";
import { ApiError, handle, ok, readJson } from "@/lib/api-utils";
import { getAuthGuard } from "@/lib/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 公开接口：用访问令牌换取签名 HttpOnly 会话 Cookie；同 IP 连续失败 5 次锁定 15 分钟。 */
export const POST = handle(async (request) => {
  const guard = getAuthGuard();
  if (!guard || !guard.authRequired) return ok({ authRequired: false, authenticated: true });
  const body = await readJson<{ token?: unknown } | null>(request);
  const token = typeof body?.token === "string" ? body.token.trim() : "";
  const result = guard.login({ headers: request.headers, token });
  if (result.status === 429) {
    // 锁定剩余时长必须机器可读：门禁页据此展示倒计时，而不是自己猜 15 分钟。
    return NextResponse.json(
      { error: result.message, details: { code: "LOGIN_LOCKED", retryAfterMs: result.retryAfterMs } },
      { status: 429, headers: { "retry-after": String(Math.ceil(result.retryAfterMs / 1000)) } },
    );
  }
  if (result.status !== 200) throw new ApiError(result.message, result.status);
  return ok({ authRequired: true, authenticated: true }, { headers: { "set-cookie": result.cookie } });
});
