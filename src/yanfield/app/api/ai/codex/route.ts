import { CODEX_CONTEXT_LIMIT, type CodexItem, type CodexTurn } from "@/lib/ai/codex";
import { runCodexStream } from "@/lib/ai/engine";
import { ApiError, handle, readJson } from "@/lib/api-utils";
import { linkedSignal, sseResponse } from "../sse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const INPUT_LIMITS = {
  messageChars: 8000,
  historyTurns: 12,
  historyTurnChars: 4000,
  draftItems: 100,
  draftChars: 32000,
  totalPromptChars: 40000,
} as const;

interface CodexBody {
  novelId?: string;
  message?: string;
  history?: CodexTurn[];
  draft?: CodexItem[];
  /** 当前章节正文节选；字符串，服务端再兜底截断到 CODEX_CONTEXT_LIMIT。 */
  contextText?: unknown;
}

interface NormalizedCodexRequest {
  novelId: string;
  message: string;
  history: CodexTurn[];
  draft: CodexItem[];
  contextText: string | undefined;
}

function ensureInput(condition: unknown, message: string): void {
  if (!condition) throw new ApiError(message, 400);
}

function historyTurnInvalid(turn: CodexTurn): boolean {
  if (!turn) return true;
  if (turn.role !== "user" && turn.role !== "assistant") return true;
  return typeof turn.content !== "string" || turn.content.length > INPUT_LIMITS.historyTurnChars;
}

function draftCardInvalid(item: CodexItem): boolean {
  return !item || typeof item !== "object" || Array.isArray(item);
}

function normalizeRequest(body: CodexBody): NormalizedCodexRequest {
  ensureInput(body && typeof body === "object" && !Array.isArray(body), "请求体必须是对象");

  const novelId = typeof body.novelId === "string" ? body.novelId : "";
  ensureInput(novelId.trim().length > 0, "缺少 novelId");

  const message = typeof body.message === "string" ? body.message : "";
  ensureInput(message.trim().length > 0, "消息不能为空");
  ensureInput(
    message.length <= INPUT_LIMITS.messageChars,
    `消息不能超过 ${INPUT_LIMITS.messageChars} 个字符`,
  );

  ensureInput(
    body.contextText == null || typeof body.contextText === "string",
    "contextText 必须是字符串",
  );
  ensureInput(body.history == null || Array.isArray(body.history), "history 必须是数组");
  ensureInput(body.draft == null || Array.isArray(body.draft), "draft 必须是数组");

  const history = body.history ?? [];
  ensureInput(
    history.length <= INPUT_LIMITS.historyTurns,
    `对话历史不能超过 ${INPUT_LIMITS.historyTurns} 轮`,
  );
  ensureInput(!history.some(historyTurnInvalid), "对话历史格式无效或单条内容过长");

  const draft = body.draft ?? [];
  ensureInput(
    draft.length <= INPUT_LIMITS.draftItems,
    `待写入卡片不能超过 ${INPUT_LIMITS.draftItems} 张`,
  );
  ensureInput(!draft.some(draftCardInvalid), "待写入卡片格式无效");

  const draftLength = JSON.stringify(draft).length;
  ensureInput(
    draftLength <= INPUT_LIMITS.draftChars,
    "待写入卡片内容过长，请精简后重试",
  );

  const contextText =
    typeof body.contextText === "string"
      ? body.contextText.trim().slice(0, CODEX_CONTEXT_LIMIT)
      : "";
  const historyLength = history.reduce((total, turn) => total + turn.content.length, 0);
  ensureInput(
    message.length + historyLength + draftLength + contextText.length <=
      INPUT_LIMITS.totalPromptChars,
    "本次资料助手输入过长，请缩短对话或待写入清单",
  );

  return { novelId, message, history, draft, contextText: contextText || undefined };
}

/** 资料助手：根据作者粘贴的文字或对话，提案要新建/修改的角色、世界观与伏笔卡。 */
export const POST = handle(async (request) => {
  const body = await readJson<CodexBody>(request);
  const input = normalizeRequest(body);
  return sseResponse((signal) =>
    runCodexStream({
      novelId: input.novelId,
      message: input.message,
      history: input.history,
      draft: input.draft,
      contextText: input.contextText || undefined,
      signal: linkedSignal(request, signal),
    }),
  );
});
