"use client";

/**
 * 档案提取客户端：POST /api/ai/archives/extract 是 SSE 流，
 * 服务端在流末尾直接 upsert 档案（action: save-archive），
 * 原档案是作者手动校订的会被保留，只补充正文里的新事实。
 * 这里负责消费流、返回结果，调用方拿到结果后刷新档案列表即可。
 */
import { hubFetch } from "@/lib/mobile/hub-connection";
import type { AiStreamEvent, StoryArchive } from "@/lib/types";

export interface ArchiveExtractResult {
  ok: boolean; archive?: StoryArchive;
  /** 原档案是作者手动校订的，本次提取保留了这些修改 */
  preservedManual?: boolean;
  /** 本次新增的「档案与正文不一致」等冲突条数 */
  newConflicts?: number; error?: string;
}

interface StreamState { archive?: StoryArchive; preservedManual: boolean; newConflicts: number; streamError?: string; }
const ABORT_RESULT = { ok: false, error: "已中止" } as const;
const isAbort = (value: unknown): boolean => value instanceof DOMException && value.name === "AbortError";
const describe = (value: unknown, fallback: string): string => (value instanceof Error ? value.message : fallback);

function consumeEvent(event: AiStreamEvent, state: StreamState): void {
  if (event.type === "error") { state.streamError = event.message; return; }
  if (event.type !== "action" || event.action.type !== "save-archive") return;
  const payload = event.action.payload as { archive?: StoryArchive; preservedManual?: boolean; newConflicts?: number } | null;
  if (payload?.archive) state.archive = payload.archive;
  state.preservedManual = payload?.preservedManual === true;
  state.newConflicts = Math.max(0, Number(payload?.newConflicts) || 0);
}

function consumeBlock(block: string, state: StreamState): void {
  const dataLine = block.split("\n").find((line) => line.startsWith("data:"));
  if (!dataLine) return;
  const payload = dataLine.slice(5).trim();
  if (!payload || payload === "[DONE]") return;
  try { consumeEvent(JSON.parse(payload) as AiStreamEvent, state); } catch { /* 忽略无法解析的噪声块 */ }
}

export async function extractChapterArchive({ novelId, chapterId, profileId, model, signal }: {
  novelId: string; chapterId: string; profileId?: string | null; model?: string | null; signal?: AbortSignal;
}): Promise<ArchiveExtractResult> {
  let response: Response;
  try {
    const body: Record<string, string> = { novelId, chapterId };
    if (profileId) body.profileId = profileId;
    if (model) body.model = model;
    response = await hubFetch("/api/ai/archives/extract", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  } catch (err) {
    return isAbort(err) ? ABORT_RESULT : { ok: false, error: describe(err, "网络错误，提取失败") };
  }

  if (!response.ok) {
    let message = `提取失败（HTTP ${response.status}）`;
    try { const failure = (await response.json()) as { error?: string }; if (failure.error) message = failure.error; } catch { /* 非 JSON 响应保留状态码提示 */ }
    return { ok: false, error: message };
  }
  if (!response.body) return { ok: false, error: "当前浏览器不支持流式响应" };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  const state: StreamState = { preservedManual: false, newConflicts: 0 };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      const blocks = pending.split("\n\n");
      pending = blocks.pop() ?? "";
      for (const block of blocks) consumeBlock(block, state);
    }
  } catch (err) {
    return isAbort(err) ? ABORT_RESULT : { ok: false, error: describe(err, "读取提取结果时中断") };
  }
  if (state.streamError) return { ok: false, error: state.streamError };
  // 连接中途断开时可能收不到结果，不能当成功
  if (!state.archive) return { ok: false, error: "没有收到档案结果，连接可能中断了，请重试。" };
  return { ok: true, archive: state.archive, preservedManual: state.preservedManual, newConflicts: state.newConflicts };
}
