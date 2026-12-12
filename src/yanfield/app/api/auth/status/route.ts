import { handle, ok } from "@/lib/api-utils";
import { getAuthGuard } from "@/lib/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 公开接口：告诉客户端当前是否需要登录、以及本次请求是否已通过鉴权。 */
export const GET = handle(async (request) => {
  const guard = getAuthGuard();
  if (!guard || !guard.authRequired) return ok({ authRequired: false, authenticated: true });
  return ok({ authRequired: true, authenticated: guard.authenticate(request.headers) });
});
