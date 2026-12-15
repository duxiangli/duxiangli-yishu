import * as repo from "@/lib/repo";
import { handle, notFound, ok } from "@/lib/api-utils";
import { queryParam } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = handle<{ id: string; messageId: string }>(async (request, context) => {
  const { id, messageId } = context.params;
  const session = repo.getChatSession(id);
  const owner = queryParam(request, "novelId");
  if (!session || owner !== session.novelId) return notFound("会话不存在");
  const removed = repo.deleteMessage(id, messageId);
  return removed ? ok({ ok: true }) : notFound("消息不存在");
});
