import type { ChatMessage } from "@/lib/types";
import * as repo from "@/lib/repo";
import { bad, handle, notFound, ok } from "@/lib/api-utils";
import {
  pickFields,
  pickEnum,
  requireString,
  queryParam,
  isObject,
  readBody,
  type FieldSpec,
  type Json,
} from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MESSAGE_FIELDS = { content: "str", actions: "json", status: "str", provider: "str", model: "str", usage: "json", error: "str" } as const satisfies FieldSpec;
const MESSAGE_STATUSES = ["aborted", "error", "streaming", "complete"] as const;
const ROLE_VALUES = ["assistant", "user"] as const;

async function listSessionMessages(
  request: Request,
  context: { params: { id: string } },
): Promise<Response> {
  const { id } = context.params;
  const session = repo.getChatSession(id);
  if (!session || queryParam(request, "novelId") !== session.novelId) {
    return notFound("会话不存在");
  }
  const query = parsePageQuery(request);
  if ("error" in query) return bad(query.error);
  const page = repo.listMessagesPage(id, query.beforeId, query.limit);
  if (!page) return bad("消息分页游标无效");
  return ok(page);
}

async function createSessionMessage(
  request: Request,
  context: { params: { id: string } },
): Promise<Response> {
  const { id } = context.params;
  const body = await readBody(request);
  const session = repo.getChatSession(id);
  if (!session) return notFound("会话不存在");
  if (requireString(body, "novelId", "novelId") !== session.novelId) {
    return notFound("会话不存在");
  }
  const parsed = parseMessageBody(body);
  if (parsed.error) return bad(parsed.error);
  return ok(repo.addMessage(id, { ...parsed.fields, role: parsed.role }), {
    status: 201,
  });
}

export const GET = handle<{ id: string }>(listSessionMessages);
export const POST = handle<{ id: string }>(createSessionMessage);

type MessagePageQuery = { limit: number; beforeId: string | null };

function parsePageQuery(request: Request): MessagePageQuery | { error: string } {
  const search = new URL(request.url).searchParams;
  const beforeId = search.get("before");
  const rawLimit = search.get("limit");
  if (rawLimit === null) return { limit: 80, beforeId };
  const limit = Number(rawLimit);
  if (!(Number.isInteger(limit) && limit >= 1 && limit <= 100)) {
    return { error: "limit 必须是 1 到 100 之间的整数" };
  }
  return { limit, beforeId };
}

type ParsedMessage = {
  role: "user" | "assistant";
  fields: Partial<ChatMessage>;
  error?: string;
};

function parseMessageBody(body: Json): ParsedMessage {
  const role = pickEnum(body, "role", ROLE_VALUES, "消息角色");
  if (role === undefined) {
    return { role: "user", fields: {}, error: "role 必须是 user 或 assistant" };
  }
  const fields = pickFields<Partial<ChatMessage>>(body, MESSAGE_FIELDS);
  const status = pickEnum(body, "status", MESSAGE_STATUSES, "消息状态");
  if (status !== undefined) fields.status = status;
  const { actions, usage } = fields;
  if (actions !== undefined && Array.isArray(actions) === false) {
    return { role, fields, error: "actions 必须是数组" };
  }
  if (usage !== undefined && usage !== null && isObject(usage) === false) {
    return { role, fields, error: "usage 必须是对象或 null" };
  }
  return { role, fields };
}
