import type { ChatSession } from "@/lib/types";
import * as repo from "@/lib/repo";
import { bad, handle, notFound, ok } from "@/lib/api-utils";
import { AGENT_IDS, pickEnum, pickFields, queryParam, readBody, requireString, type FieldSpec, type Json } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SESSION_FIELDS: FieldSpec = { title: "str", chapterId: "str|null", agentId: "str", mode: "str" };
const MODE_VALUES = ["chat", "collaborate"] as const;

async function getSession(request: Request, context: { params: { id: string } }): Promise<Response> {
  const found = sessionAtPath(request, context.params.id);
  if (!found) return notFound("会话不存在");
  return ok(found);
}

async function updateSession(request: Request, context: { params: { id: string } }): Promise<Response> {
  const current = repo.getChatSession(context.params.id);
  if (!current) return notFound("会话不存在");
  const body = await readBody(request);
  const result = buildPatch(body, current.novelId);
  if ("errorStatus" in result) {
    if (result.errorStatus === 404) return notFound(result.errorMessage);
    return bad(result.errorMessage);
  }
  const updated = repo.updateChatSession(context.params.id, result.patch);
  return ok(updated);
}

async function removeSession(request: Request, context: { params: { id: string } }): Promise<Response> {
  const found = sessionAtPath(request, context.params.id);
  if (!found) return notFound("会话不存在");
  const sessionId = context.params.id;
  repo.deleteChatSession(sessionId);
  const removed = { ok: true };
  return ok(removed);
}

export const GET = handle<{ id: string }>(getSession);
export const PATCH = handle<{ id: string }>(updateSession);
export const DELETE = handle<{ id: string }>(removeSession);

function chapterIsInNovel(chapterRef: string | null | undefined, bookId: string): boolean {
  if (chapterRef === undefined || chapterRef === null || chapterRef === "") return true;
  const found = repo.getChapter(chapterRef);
  if (found === undefined) return false;
  return found.novelId === bookId;
}

function sessionAtPath(request: Request, id: string) {
  const session = repo.getChatSession(id);
  if (!session) return undefined;
  if (queryParam(request, "novelId") !== session.novelId) return undefined;
  return session;
}

type SessionPatchResult =
  | { patch: Partial<ChatSession> }
  | { errorStatus: 400 | 404; errorMessage: string };

function buildPatch(body: Json, currentNovelId: string): SessionPatchResult {
  if (requireString(body, "novelId", "novelId") !== currentNovelId) {
    return { errorStatus: 404, errorMessage: "会话不存在" };
  }
  const patch = pickFields<Partial<ChatSession>>(body, SESSION_FIELDS);
  const agentId = pickEnum(body, "agentId", AGENT_IDS, "智能体");
  if (agentId) patch.agentId = agentId;
  const mode = pickEnum(body, "mode", MODE_VALUES, "会话模式");
  if (mode) patch.mode = mode;
  if (typeof patch.title === "string") {
    const trimmed = patch.title.trim();
    if (!trimmed) {
      return { errorStatus: 400, errorMessage: "会话标题不能为空" };
    }
    patch.title = trimmed;
  }
  if (!chapterIsInNovel(patch.chapterId, currentNovelId)) {
    return { errorStatus: 400, errorMessage: "章节不存在或不属于该作品" };
  }
  if (Object.keys(patch).length === 0) {
    return { errorStatus: 400, errorMessage: "没有可更新的字段" };
  }
  return { patch };
}
