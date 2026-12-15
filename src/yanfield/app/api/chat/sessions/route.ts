import type { ChatSession } from "@/lib/types";
import * as repo from "@/lib/repo";
import { bad, handle, notFound, ok } from "@/lib/api-utils";
import { pickFields, pickEnum, readBody, requireString, queryParam, AGENT_IDS, type FieldSpec, type Json } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SESSION_FIELDS = { title: "str", chapterId: "str|null", agentId: "str", mode: "str" } as const satisfies FieldSpec;
const MODE_VALUES = ["collaborate", "chat"] as const;

async function listSessions(request: Request): Promise<Response> {
  const novelId = queryParam(request, "novelId");
  if (!novelId) {
    return bad("缺少查询参数 novelId");
  }
  // 列表端点对父资源缺失保持宽松：级联删除后的陈旧请求返回空列表而不是 404
  const items = repo.getNovel(novelId) ? repo.listChatSessions(novelId) : [];
  return ok({ items });
}

async function createSession(request: Request): Promise<Response> {
  const body = await readBody(request);
  const novelId = requireString(body, "novelId", "novelId");
  const novel = repo.getNovel(novelId);
  if (!novel) {
    return notFound("作品不存在");
  }

  const input = readSessionFields(body);
  const chapterId = resolveSessionChapter(novelId, input.chapterId);
  if (chapterId === false) {
    return bad("章节不存在或不属于该作品");
  }
  if (chapterId !== undefined) {
    input.chapterId = chapterId;
  }
  return ok(repo.createChatSession(novelId, input), { status: 201 });
}

export const GET = handle(listSessions);
export const POST = handle(createSession);

/** 返回章 id，null 原样，undefined 表示未提供；false 表示校验失败 */
function resolveSessionChapter(bookId: string, chapterRef: string | null | undefined) {
  if (chapterRef === undefined || chapterRef === null) return chapterRef;
  const found = repo.getChapter(chapterRef);
  if (found?.novelId !== bookId) return false;
  return chapterRef;
}

function validatedSessionEnums(body: Json): Partial<ChatSession> {
  const result: Partial<ChatSession> = {};
  const agentId = pickEnum(body, "agentId", AGENT_IDS, "智能体");
  const mode = pickEnum(body, "mode", MODE_VALUES, "会话模式");
  if (agentId) result.agentId = agentId;
  if (mode) result.mode = mode;
  return result;
}

function readSessionFields(body: Json): Partial<ChatSession> {
  const input = pickFields<Partial<ChatSession>>(body, SESSION_FIELDS);
  Object.assign(input, validatedSessionEnums(body));
  if (typeof input.title === "string") {
    const trimmed = input.title.trim();
    if (trimmed) {
      input.title = trimmed;
    } else {
      delete input.title;
    }
  }
  return input;
}
