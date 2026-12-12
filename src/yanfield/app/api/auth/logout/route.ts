import { handle, ok } from "@/lib/api-utils";
import { getAuthGuard } from "@/lib/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 清除会话 Cookie（受鉴权保护）。 */
export const POST = handle(async (request) => {
  const guard = getAuthGuard();
  if (!guard || !guard.authRequired) return ok({ ok: true });
  return ok({ ok: true }, { headers: { "set-cookie": guard.logoutCookie(request.headers) } });
});
