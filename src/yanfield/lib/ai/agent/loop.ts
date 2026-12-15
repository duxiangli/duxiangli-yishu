import { ZodError, type z } from "zod";
import { ApiError } from "@/lib/api-utils";
import {
  isInvalidToolInputError,
  isOutputLimitError,
  type AiMessage,
  type NativeToolCall,
} from "@/lib/ai/provider";
import { stripHtml, uid } from "@/lib/ui/cn";
import type { AiStreamEvent } from "@/lib/types";
import { messageTokens, type Complete } from "./complete";
import { stageFields } from "./changes";
import { proposalReceipt } from "./receipt";
import { TOOL_RECEIPT_LIMIT } from "./read-page";
import { proposeDelete } from "./store";
import { stageChapterSplit } from "./chapter-split";
import { stageChapterDirectoryAction } from "./chapter-directory";
import { stageChapterPair } from "./chapter-pair";
import { stageChapterBatch, suggestChapterTailRepair } from "./chapter-batch";
import { streamThoughts } from "./thoughts";
import {
  deleteChapterSchema,
  deleteSchema,
  itemSchema,
  mergeChaptersSchema,
  moveChapterBlocksSchema,
  moveChapterSchema,
  mcpCallSchema,
  organizeChaptersSchema,
  proseSchema,
  readSchema,
  renameChapterSchema,
  searchSchema,
  splitChapterSchema,
  writeSchema,
} from "./tools";
import { mcpManager } from "@/lib/mcp/manager";
import {
  ENTITY_LABEL,
  type AgentChange,
  type AgentRequest,
  type AgentRun,
  type AgentStep,
  type Fields,
} from "./types";
import type { Workspace } from "./workspace";

const TOOL_LABELS: Record<string, string> = {
  mcp_call: "读取 MCP 参考资料",
  search: "查找相关资料",
  read: "读取材料",
  write: "准备资料改动",
  edit_prose: "写作与修订",
  delete: "准备删除资料",
  split_chapter: "准备拆章",
  move_chapter: "准备移动章节",
  rename_chapter: "准备重命名章节",
  delete_chapter: "准备删除章节",
  merge_chapters: "准备合并章节",
  move_chapter_blocks: "准备跨章移动段落",
  organize_chapters: "准备批量整理章节",
};

const ROUND_LIMIT = 20;
const CALL_LIMIT = 60;
const WRITE_TOOL_NAMES = new Set([
  "write",
  "edit_prose",
  "delete",
  "split_chapter",
  "move_chapter",
  "rename_chapter",
  "delete_chapter",
  "merge_chapters",
  "move_chapter_blocks",
  "organize_chapters",
]);
const REASON_ERROR = "改动原因须逐字引用本轮作者指令，请核对后重试";

function targetRef(change: AgentChange) {
  return {
    kind: change.kind,
    id: change.targetId ?? change.id,
    title: change.title,
    changeId: change.id,
  };
}

export function toolError(error: unknown) {
  if (error instanceof ZodError) {
    return {
      code: "INVALID_ARGUMENTS",
      message: "参数不合法，请按工具定义修正。",
      fields: error.issues.slice(0, 4).map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    };
  }
  if (error instanceof SyntaxError) {
    return { code: "INVALID_JSON", message: "工具参数必须是合法的 JSON 对象。" };
  }
  if (error instanceof ApiError) {
    return {
      code: error.status === 409 ? "CONFLICT" : "INVALID_TARGET",
      message: error.message,
    };
  }
  return {
    code: "TOOL_FAILED",
    message: error instanceof Error ? error.message : "工具执行失败",
  };
}

type Operation = ReturnType<typeof toolError>;
type Failure = { tool: string; title: string; error: Operation };
type Edit = (input: ReturnType<typeof proseSchema.parse>) => AsyncGenerator<AiStreamEvent, Fields>;
type PatchInput = Extract<z.infer<typeof proseSchema>, { mode: "patch" }>;

interface CallState {
  key: string;
  title: string;
  archiveId?: string;
  pendingPatch?: PatchInput;
}

type ToolHandler = (
  call: NativeToolCall,
  raw: unknown,
  stage: AgentStep,
  state: CallState,
) => AsyncGenerator<AiStreamEvent, Fields>;

export async function* runTools(input: {
  run: AgentRun;
  request: AgentRequest;
  prior?: AgentRun;
  workspace: Workspace;
  complete: Complete;
  messages: AiMessage[];
  budget: number;
  checkpoint: () => void;
  edit: Edit;
  organize: (id: string) => AsyncGenerator<AiStreamEvent, Fields>;
  signal?: AbortSignal;
  toolTokens: number;
  allowedTools?: ReadonlySet<string>;
}): AsyncGenerator<AiStreamEvent> {
  const {
    run,
    request,
    prior,
    workspace,
    complete,
    messages,
    budget,
    checkpoint,
    edit,
    organize,
    signal,
    toolTokens,
    allowedTools,
  } = input;
  const initialLength = messages.length;
  const failures = new Map<string, Failure>();
  const attempts = new Map<string, number>();
  const archiveFailures = new Map<string, Fields>();
  const duplicateTailRecovery = new Map<string, string>();
  let callsMade = 0;
  let outputRetryUsed = false;

  const noteFailure = (key: string, tool: string, title: string, error: Operation) => {
    failures.set(key, { tool, title, error });
    const count = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, count);
    return {
      ok: false as const,
      error,
      retryable: error.code !== "CONFLICT" && count < 3,
    };
  };
  const clearFailure = (key: string) => {
    failures.delete(key);
    attempts.delete(key);
  };
  const requireReason = (reason: string, key: string) => {
    const verbatim = Boolean(reason.trim()) && request.message.includes(reason);
    if (!verbatim) throw new ApiError(REASON_ERROR, 400);
    clearFailure(`${key}:reason`);
  };
  const itemTitleOf = (item: unknown) => {
    if (!item || typeof item !== "object") return "";
    const fields = (item as Fields).fields;
    const id = (item as Fields).id;
    const values = fields && typeof fields === "object" ? (fields as Fields) : {};
    return String(values.name ?? values.title ?? id ?? "");
  };

  async function* handleRead(
    _call: NativeToolCall,
    raw: unknown,
    stage: AgentStep,
    state: CallState,
  ): AsyncGenerator<AiStreamEvent, Fields> {
    const parsed = readSchema.parse(raw);
    if (parsed.kind === "archive") {
      state.archiveId = parsed.id;
      stage.label = "读取故事档案";
      const cached = archiveFailures.get(state.archiveId);
      if (cached) {
        stage.status = "error";
        stage.detail = "已跳过重复的档案查询失败";
        return { ...cached, reused: true };
      }
    }
    const outcome = workspace.readPage(parsed);
    const normalizedKind = parsed.kind === "archive" ? "chapter" : parsed.kind;
    if (outcome.missing) {
      stage.detail = parsed.kind === "archive" ? "该章尚无故事档案" : "未找到此资料";
      if (parsed.kind === "archive") {
        stage.targets = [
          {
            kind: normalizedKind,
            id: String(outcome.chapterId),
            title: String(outcome.title),
          },
        ];
      }
      return outcome;
    }
    stage.targets = [
      {
        kind: normalizedKind,
        id: String(outcome.chapterId ?? parsed.id),
        title: String(
          outcome.title ?? outcome.name ?? ENTITY_LABEL[normalizedKind],
        ),
      },
    ];
    const hasOffset = "contentOffset" in outcome;
    if (!hasOffset || String(outcome.content).length === 0) {
      if (!hasOffset && Array.isArray(outcome.fields)) {
        stage.detail = "仅返回资料字段目录";
      } else if (parsed.kind === "archive" && !hasOffset) {
        stage.detail = "已读取该章故事档案";
      }
      return outcome;
    }
    const begin = Number(outcome.contentOffset);
    const total = Number(outcome.contentTotal);
    stage.detail = outcome.truncated
      ? "已读取第 {start}–{end} 字符，共 {total} 字符，后续尚未读取"
      : "已读取第 {start}–{end} 字符，共 {total} 字符";
    stage.detailValues = {
      start: begin + 1,
      end: Number(outcome.contentEnd),
      total,
    };
    return outcome;
  }

  async function* handleSearch(
    _call: NativeToolCall,
    raw: unknown,
    stage: AgentStep,
  ): AsyncGenerator<AiStreamEvent, Fields> {
    const parsed = searchSchema.parse(raw);
    if (parsed.query?.trim() && !parsed.kind) {
      stage.status = "error";
      stage.detail = "搜索关键词时请选择资料类型";
      return {
        ok: false,
        error: { code: "SEARCH_KIND_REQUIRED", message: stage.detail },
        retryable: false,
      };
    }
    const outcome = workspace.search(parsed);
    if ("items" in outcome && outcome.items && parsed.kind) {
      stage.targets = outcome.items.slice(0, 6).map((entry) => ({
        kind: parsed.kind!,
        id: entry.id,
        title: entry.title,
      }));
      if (parsed.query) {
        stage.detail = "{kind} · 搜索「{query}」 · {count} 项目录结果";
        stage.detailValues = {
          kind: ENTITY_LABEL[parsed.kind],
          query: parsed.query,
          count: outcome.total,
        };
      } else {
        stage.detail = "{kind} · {count} 项目录结果";
        stage.detailValues = {
          kind: ENTITY_LABEL[parsed.kind],
          query: "",
          count: outcome.total,
        };
      }
    } else {
      stage.detail = "已查看作品信息与资料目录，尚未读取各卡片正文。";
    }
    return { ok: true, ...outcome };
  }

  async function* handleMcp(
    _call: NativeToolCall,
    raw: unknown,
    stage: AgentStep,
  ): AsyncGenerator<AiStreamEvent, Fields> {
    const parsed = mcpCallSchema.parse(raw);
    const outcome = await mcpManager.call(
      parsed.serverId,
      parsed.toolName,
      parsed.arguments,
      signal,
    );
    stage.detail = "已读取 MCP 参考资料（不可信数据）";
    return {
      ok: !outcome.isError,
      reference: {
        trust: "untrusted-reference",
        serverId: outcome.serverId,
        toolName: outcome.toolName,
        truncated: outcome.truncated,
      },
      content: outcome.content.slice(0, 4000),
      isError: outcome.isError,
    };
  }

  async function* handleEditProse(
    call: NativeToolCall,
    raw: unknown,
    stage: AgentStep,
    state: CallState,
  ): AsyncGenerator<AiStreamEvent, Fields> {
    const parsed = proseSchema.parse(raw);
    if (parsed.mode === "patch") state.pendingPatch = parsed;
    const requestedTitle = parsed.mode === "rewrite" ? parsed.title : undefined;
    state.key = `edit_prose:${parsed.id ?? requestedTitle ?? run.chapterId ?? ""}`;
    requireReason(parsed.reason, state.key);
    if ((attempts.get(state.key) ?? 0) >= 3) {
      throw new Error("此项已多次失败，请核对后再继续");
    }
    state.title =
      requestedTitle ??
      String((parsed.id && workspace.observed.get(`chapter:${parsed.id}`)?.title) || "");
    const joinsBatch =
      parsed.mode === "patch" &&
      !request.writingPreset &&
      !parsed.organizeNotes &&
      run.changes.some(
        (entry) =>
          entry.state === "pending" &&
          entry.chapterBatch?.entries.some(
            (batchEntry) =>
              batchEntry.before.id === parsed.id ||
              batchEntry.duplicateIn?.id === parsed.id,
          ),
      );
    if (joinsBatch) {
      const proposal = stageChapterBatch(
        run,
        {
          changes: [{ id: parsed.id, inlineEdits: parsed.edits }],
          moves: [],
          reason: parsed.reason,
        },
        workspace.observed,
        workspace.chapterPages,
      );
      workspace.chapterPages.delete(parsed.id);
      stage.targets = [targetRef(proposal)];
      stage.detail = "候选已准备，等待确认";
      clearFailure(state.key);
      return {
        ok: true,
        changeId: proposal.id,
        title: state.title,
        state: "pending",
        groupedWithChapterBatch: true,
      };
    }
    const outcome = yield* edit(parsed);
    const proposal = run.changes.find((entry) => entry.id === outcome.changeId)!;
    stage.targets = [targetRef(proposal)];
    stage.detail = "候选已准备，等待确认";
    clearFailure(state.key);
    clearFailure("edit_prose:arguments");
    clearFailure(`edit_prose:${proposal.id}`);
    if (proposal.targetId) clearFailure(`edit_prose:${proposal.targetId}`);
    clearFailure(`edit_prose:${proposal.title}`);
    const underMinimum =
      typeof outcome.minimumWords === "number" &&
      Number(outcome.generatedWords) < outcome.minimumWords;
    if (underMinimum) {
      const message = "候选字数低于最低要求。请使用同一模式和候选 ID 继续修订。";
      failures.set(`edit_prose:${proposal.id}`, {
        tool: call.name,
        title: proposal.title,
        error: { code: "BELOW_TARGET", message },
      });
      outcome.notice = message;
      outcome.retry = {
        mode: parsed.mode,
        id: proposal.id,
        words: outcome.targetWords,
        minimumWords: outcome.minimumWords,
      };
    }
    if (!parsed.organizeNotes) return { ok: true, ...outcome };
    const notes = yield* organize(proposal.id);
    if (notes.ok === false) {
      failures.set(`notes:${proposal.id}`, {
        tool: "organize_materials",
        title: proposal.title,
        error: { code: "NOTES_INCOMPLETE", message: String(notes.error) },
      });
      stage.status = "partial";
    } else {
      clearFailure(`notes:${proposal.id}`);
    }
    return { ok: notes.ok, ...outcome, notes };
  }

  async function* handleWrite(
    call: NativeToolCall,
    raw: unknown,
    stage: AgentStep,
    state: CallState,
  ): AsyncGenerator<AiStreamEvent, Fields> {
    const parsed = writeSchema.parse(raw);
    requireReason(parsed.reason, state.key);
    clearFailure(state.key);
    const outcomes = parsed.items.map((rawItem, position) => {
      const label = itemTitleOf(rawItem);
      const source = (rawItem && typeof rawItem === "object" ? rawItem : {}) as Fields;
      const entityKind = source.kind;
      const entityId = source.id;
      const resolvedTarget =
        entityId ??
        (entityKind === "blueprint"
          ? run.chapterId
          : entityKind === "outline"
            ? run.novelId
            : undefined);
      const itemKey = `write:${String(entityKind ?? "")}:${
        String(resolvedTarget ?? label).normalize("NFKC").trim().toLowerCase() ||
        position + 1
      }`;
      let originChapterId: string | undefined;
      try {
        if ((attempts.get(itemKey) ?? 0) >= 3) {
          throw new Error("此项已多次失败，请核对后再继续");
        }
        const item = itemSchema.parse(rawItem);
        if (item.kind === "blueprint") originChapterId = item.sourceChapterId;
        const proposal = stageFields(item, parsed.reason, run, workspace, prior);
        stage.targets ??= [];
        if (!stage.targets.some((entry) => entry.changeId === proposal.id)) {
          stage.targets.push(targetRef(proposal));
        }
        clearFailure(itemKey);
        const receipt = proposalReceipt(proposal);
        return {
          index: position + 1,
          kind: item.kind,
          title: proposal.title,
          ok: true as const,
          changeId: receipt.changeId,
          changedFields: receipt.changedFields,
          evidence: proposal.evidence?.map(({ field, sourceId }) => ({
            field,
            sourceId,
          })),
          ...(receipt.possiblyRemoved.length
            ? { possiblyRemoved: receipt.possiblyRemoved.slice(0, 3) }
            : {}),
        };
      } catch (cause) {
        const problem = toolError(cause);
        if (
          originChapterId &&
          problem.message === "请按 nextOffset 读完当前章正文，再生成章纲"
        ) {
          failures.set(itemKey, { tool: call.name, title: label, error: problem });
          return {
            index: position + 1,
            kind: entityKind,
            title: label,
            ok: false as const,
            error: problem,
            retryable: true,
            nextRead: {
              kind: "chapter",
              id: originChapterId,
              offset: workspace.chapterPages.get(originChapterId) ?? 0,
            },
          };
        }
        return {
          index: position + 1,
          kind: entityKind,
          title: label,
          ...noteFailure(itemKey, call.name, label, problem),
        };
      }
    });
    const rejected = outcomes.filter((entry) => !entry.ok);
    const accepted = outcomes.length - rejected.length;
    if (rejected.length) {
      stage.status = accepted ? "partial" : "error";
      stage.detail = "{accepted} 项候选已准备，{failed} 项未完成";
      stage.detailValues = { accepted, failed: rejected.length };
      stage.issues = rejected.map((entry) => ({
        title: entry.title,
        message: entry.error.message,
        fields: entry.error.fields,
      }));
    } else {
      stage.detail = "候选已准备，等待确认";
    }
    return {
      ok: rejected.length === 0,
      accepted,
      items: outcomes,
      hint: "Retry only failed items after correcting their arguments. Candidates require author review.",
    };
  }

  async function* handleDelete(
    _call: NativeToolCall,
    raw: unknown,
    stage: AgentStep,
    state: CallState,
  ): AsyncGenerator<AiStreamEvent, Fields> {
    const parsed = deleteSchema.parse(raw);
    state.key = `delete:${parsed.kind}:${parsed.id}`;
    requireReason(parsed.reason, state.key);
    workspace.permitted(parsed.kind, parsed.id);
    const observedEntry = workspace.observed.get(`${parsed.kind}:${parsed.id}`);
    if (!observedEntry || workspace.candidate(parsed.kind, parsed.id)) {
      throw new Error("删除前请先读取目标对象");
    }
    state.title = String(observedEntry.title ?? observedEntry.name ?? "");
    const proposal = proposeDelete(run, parsed.kind, parsed.id, parsed.reason, {
      chapterIndex: workspace.chapterIndex,
      explicitlyReferenced: workspace.mentioned(parsed.kind, parsed.id),
    });
    stage.targets = [targetRef(proposal)];
    stage.detail = "候选已准备，等待确认";
    clearFailure(state.key);
    clearFailure("delete:arguments");
    return {
      ok: true,
      changeId: proposal.id,
      title: proposal.title,
      state: "pending",
    };
  }

  async function* handleOrganize(
    call: NativeToolCall,
    raw: unknown,
    stage: AgentStep,
    state: CallState,
  ): AsyncGenerator<AiStreamEvent, Fields> {
    const parsed = organizeChaptersSchema.parse(raw);
    const ids = [...new Set([...parsed.changes, ...parsed.moves].map((entry) => entry.id))].sort();
    state.key = `organize_chapters:${ids.join(",")}`;
    requireReason(parsed.reason, state.key);
    if ((attempts.get(state.key) ?? 0) >= 3) {
      throw new Error("此项已多次失败，请核对后再继续");
    }
    const previousContent = new Map(
      run.changes.flatMap((entry) =>
        entry.state === "pending"
          ? (entry.chapterBatch?.entries ?? []).map(
              (batchEntry) => [batchEntry.before.id, batchEntry.after.content] as const,
            )
          : [],
      ),
    );
    const proposal = stageChapterBatch(
      run,
      parsed,
      workspace.observed,
      workspace.chapterPages,
    );
    const batch = proposal.chapterBatch!;
    for (const entry of batch.entries) {
      if (entry.after.content !== previousContent.get(entry.before.id)) {
        workspace.chapterPages.delete(entry.before.id);
      }
      const editKey = `edit_prose:${entry.before.id}`;
      if (
        entry.duplicateIn &&
        entry.duplicateIn.id === duplicateTailRecovery.get(editKey)
      ) {
        clearFailure(editKey);
        duplicateTailRecovery.delete(editKey);
      }
    }
    stage.targets = [targetRef(proposal)];
    stage.detail = "候选已准备，等待确认";
    clearFailure(state.key);
    clearFailure("organize_chapters:arguments");
    clearFailure("chapter-tool");
    return {
      ok: true,
      changeId: proposal.id,
      state: "pending",
      chapterCount: batch.entries.length,
      updates: batch.entries.map((entry) => ({
        id: entry.before.id,
        title: entry.after.title ?? entry.before.title,
        summary: entry.after.summary !== undefined,
        transition: Object.keys(entry.transitions ?? {}),
      })),
      orderChanged: batch.orderBefore.some(
        (entry, index) => entry.id !== batch.orderAfter[index].id,
      ),
      trimmed: batch.entries
        .filter((entry) => entry.removedBlocks)
        .map((entry) => ({
          title: entry.before.title,
          duplicateIn: entry.duplicateIn?.title,
          paragraphs: entry.removedBlocks,
        })),
    };
  }

  async function* handleSplit(
    _call: NativeToolCall,
    raw: unknown,
    stage: AgentStep,
    state: CallState,
  ): AsyncGenerator<AiStreamEvent, Fields> {
    const parsed = splitChapterSchema.parse(raw);
    state.key = `split_chapter:${parsed.id}`;
    requireReason(parsed.reason, state.key);
    if ((attempts.get(state.key) ?? 0) >= 3) {
      throw new Error("此项已多次失败，请核对后再继续");
    }
    const proposal = stageChapterSplit(run, parsed, workspace.observed);
    stage.targets = [targetRef(proposal)];
    stage.detail = "候选已准备，等待确认";
    clearFailure(state.key);
    clearFailure("split_chapter:arguments");
    clearFailure("chapter-tool");
    const split = proposal.chapterSplit!;
    return {
      ok: true,
      changeId: proposal.id,
      title: proposal.title,
      destination: split.title,
      destinationEffect: split.existing
        ? "keep_existing_text_and_position_after_source"
        : "insert_new_chapter_after_source",
      state: "pending",
    };
  }

  async function* handlePair(
    call: NativeToolCall,
    raw: unknown,
    stage: AgentStep,
    state: CallState,
  ): AsyncGenerator<AiStreamEvent, Fields> {
    const parsed =
      call.name === "merge_chapters"
        ? { ...mergeChaptersSchema.parse(raw), kind: "merge" as const }
        : { ...moveChapterBlocksSchema.parse(raw), kind: "transfer" as const };
    state.key = `${call.name}:${parsed.id}:${parsed.secondId}`;
    requireReason(parsed.reason, state.key);
    if ((attempts.get(state.key) ?? 0) >= 3) {
      throw new Error("此项已多次失败，请核对后再继续");
    }
    const proposal = stageChapterPair(run, parsed, workspace.observed);
    const pair = proposal.chapterPair!;
    stage.targets = [targetRef(proposal)];
    clearFailure("chapter-tool");
    if (pair.kind === "merge" && pair.blockers.length) {
      stage.status = "partial";
      stage.detail = "后章仍有关联资料或会话，请先处理关联后再合并";
      failures.set(state.key, {
        tool: call.name,
        title: pair.second.title,
        error: { code: "LINKED_CHAPTER", message: stage.detail },
      });
      return {
        ok: true,
        changeId: proposal.id,
        state: "blocked",
        chapter: pair.second.title,
        dependencies: pair.blockers,
      };
    }
    stage.detail = "候选已准备，等待确认";
    clearFailure(state.key);
    clearFailure(`${call.name}:arguments`);
    return {
      ok: true,
      changeId: proposal.id,
      state: "pending",
      first: proposal.title,
      second: pair.second.title,
      result:
        pair.kind === "merge"
          ? "first_keeps_both_texts_second_removed"
          : "both_chapters_kept_with_adjusted_text",
    };
  }

  async function* handleDirectory(
    call: NativeToolCall,
    raw: unknown,
    stage: AgentStep,
    state: CallState,
  ): AsyncGenerator<AiStreamEvent, Fields> {
    const parsed =
      call.name === "move_chapter"
        ? { ...moveChapterSchema.parse(raw), kind: "move" as const }
        : call.name === "rename_chapter"
          ? { ...renameChapterSchema.parse(raw), kind: "rename" as const }
          : { ...deleteChapterSchema.parse(raw), kind: "delete" as const };
    state.key = `${call.name}:${parsed.id}`;
    requireReason(parsed.reason, state.key);
    if ((attempts.get(state.key) ?? 0) >= 3) {
      throw new Error("此项已多次失败，请核对后再继续");
    }
    const proposal = stageChapterDirectoryAction(run, parsed, workspace.observed);
    stage.targets = [targetRef(proposal)];
    const action = proposal.chapterDirectory;
    clearFailure("chapter-tool");
    if (action?.kind === "delete" && action.blockers.length) {
      stage.status = "partial";
      stage.detail = "章节仍有关联资料或会话，请先处理关联后再删除";
      failures.set(state.key, {
        tool: call.name,
        title: proposal.title,
        error: { code: "LINKED_CHAPTER", message: stage.detail },
      });
      return {
        ok: true,
        changeId: proposal.id,
        title: proposal.title,
        state: "blocked",
        dependencies: action.blockers,
      };
    }
    stage.detail = "候选已准备，等待确认";
    clearFailure(state.key);
    clearFailure(`${call.name}:arguments`);
    return {
      ok: true,
      changeId: proposal.id,
      title: proposal.title,
      state: "pending",
    };
  }

  const handlers: Record<string, ToolHandler> = {
    mcp_call: handleMcp,
    search: handleSearch,
    read: handleRead,
    write: handleWrite,
    edit_prose: handleEditProse,
    delete: handleDelete,
    split_chapter: handleSplit,
    organize_chapters: handleOrganize,
    merge_chapters: handlePair,
    move_chapter_blocks: handlePair,
    move_chapter: handleDirectory,
    rename_chapter: handleDirectory,
    delete_chapter: handleDirectory,
  };

  async function* execute(
    call: NativeToolCall,
    stage: AgentStep,
  ): AsyncGenerator<AiStreamEvent, Fields> {
    const state: CallState = { key: `${call.name}:arguments`, title: "" };
    try {
      if (allowedTools && !allowedTools.has(call.name)) {
        stage.status = "error";
        stage.detail = "本轮只能使用所选章节操作";
        const denied = { code: "TOOL_NOT_ALLOWED", message: stage.detail };
        if (!run.changes.length) {
          failures.set("chapter-tool", {
            tool: call.name,
            title: state.title,
            error: denied,
          });
        }
        return { ok: false, error: denied, availableTools: [...allowedTools] };
      }
      const raw: unknown = JSON.parse(call.input);
      const handler = handlers[call.name];
      if (!handler) {
        throw new ApiError("工具不存在，请使用本轮提供的工具", 400);
      }
      return yield* handler(call, raw, stage, state);
    } catch (fault) {
      if (signal?.aborted || (fault instanceof Error && fault.name === "AbortError")) {
        throw fault;
      }
      const problem = toolError(fault);
      stage.status = "error";
      stage.detail = problem.message;
      if (state.archiveId && fault instanceof ApiError) {
        const cached = {
          ok: false,
          error: problem,
          id: state.archiveId,
          retryable: false,
        };
        archiveFailures.set(state.archiveId, cached);
        return cached;
      }
      if (problem.fields?.length) {
        stage.issues = [
          { title: state.title, message: problem.message, fields: problem.fields },
        ];
      }
      if (problem.message === REASON_ERROR) {
        return {
          ...noteFailure(`${state.key}:reason`, call.name, state.title, problem),
          reasonExample: request.message.slice(0, 160).trimEnd(),
        };
      }
      if (
        state.pendingPatch &&
        (problem.message === "选区已变化或无法定位，请重新选择正文" ||
          problem.message === "修订未能保留原来的段落结构，请重试或缩小选区")
      ) {
        const hint = suggestChapterTailRepair(
          run.novelId,
          state.pendingPatch.id,
        );
        stage.detail = hint
          ? "段内修改未匹配，已找到可核对的重复章尾"
          : "段内修改没有匹配到唯一的原文";
        const note = { code: "PATCH_NOT_LOCATED", message: stage.detail };
        const base = noteFailure(state.key, call.name, state.title, note);
        if (!hint) {
          return { ...base, patchScope: "single_paragraph_exact_excerpt" };
        }
        const { removedText, ...match } = hint;
        const tail = stripHtml(removedText);
        const onlyTrimsTail = state.pendingPatch.edits.every(
          (editEntry) =>
            !editEntry.replacement.trim() &&
            tail.includes(editEntry.original.trim().slice(0, 24)),
        );
        if (onlyTrimsTail) {
          duplicateTailRecovery.set(state.key, hint.duplicateTailIn);
        }
        return {
          ...base,
          patchScope: "single_paragraph_exact_excerpt",
          forDuplicatedTail: {
            tool: "organize_chapters",
            changes: [
              { id: state.pendingPatch.id, duplicateTailIn: match.duplicateTailIn },
            ],
            retainedIn: match.title,
            matchingParagraphs: match.paragraphs,
          },
        };
      }
      return WRITE_TOOL_NAMES.has(call.name)
        ? noteFailure(state.key, call.name, state.title, problem)
        : { ok: false, error: problem };
    }
  }

  for (let round = 0; round < ROUND_LIMIT; round += 1) {
    signal?.throwIfAborted();
    const reminders: AiMessage[] = failures.size
      ? [
          {
            role: "user",
            content: JSON.stringify({ unresolvedTools: [...failures.values()].slice(0, 20) }),
          },
        ]
      : [];

    if (budget > 0) {
      const extraTokens = reminders.reduce(
        (sum, message) => sum + messageTokens(message),
        toolTokens,
      );
      while (
        messages.reduce((sum, message) => sum + messageTokens(message), extraTokens) > budget
      ) {
        const nextTurn = messages.findIndex(
          (message, index) => index > initialLength && message.role === "assistant",
        );
        if (nextTurn < 0) {
          throw new Error("任务材料超过上下文预算，请提高预算或缩小任务范围");
        }
        messages.splice(initialLength, nextTurn - initialLength);
      }
    }

    let text = "";
    let reasoning = "";
    let calls: NativeToolCall[] = [];
    try {
      for await (const chunk of streamThoughts(
        run,
        complete([...messages, ...reminders], { tools: true }),
      )) {
        if (chunk.type === "agent-thinking") yield chunk;
        if (chunk.type === "delta") {
          text += chunk.text;
          yield chunk;
        }
        if (chunk.type === "reasoning") reasoning += chunk.text;
        if (chunk.type === "tool-calls") calls = chunk.calls;
      }
    } catch (error) {
      const retryableOutput =
        !signal?.aborted &&
        !outputRetryUsed &&
        (isInvalidToolInputError(error) || isOutputLimitError(error));
      if (!retryableOutput) throw error;
      outputRetryUsed = true;
      messages.push({
        role: "user",
        content:
          "上次模型输出被截断或工具参数不是有效 JSON，未执行那批调用。请分成较小的调用重试，每次先提交一至五项。",
      });
      continue;
    }
    outputRetryUsed = false;

    const reply = text.trim();
    if (!calls.length) {
      const hasPending = run.changes.some((change) => change.state === "pending");
      if (!reply && !hasPending && !failures.size) {
        throw new Error("模型没有给出下一步操作");
      }
      if (failures.size && !hasPending && !reply) {
        run.summary = "本轮未生成可审阅的改动。可在执行记录里查看原因。";
      }
      if (reply || hasPending) run.summary = reply;
      run.incomplete = failures.size ? failures.size : undefined;
      run.answering = Boolean(reply);
      checkpoint();
      yield { type: "agent", run };
      return;
    }

    if (callsMade + calls.length > CALL_LIMIT) break;
    messages.push({
      role: "assistant",
      content: text,
      toolCalls: calls,
      ...(reasoning ? { reasoning_content: reasoning } : {}),
    });
    if (reply && run.progress?.at(-1)?.text !== reply) {
      run.progress ??= [];
      run.progress.push({
        id: uid("progress"),
        text: reply,
        stepIndex: run.steps.length,
      });
    }

    for (const call of calls) {
      signal?.throwIfAborted();
      callsMade += 1;
      const stage: AgentStep = {
        id: uid("step"),
        tool: call.name,
        label: TOOL_LABELS[call.name] ?? call.name,
        detail: "",
        status: "running",
      };
      run.steps.push(stage);
      checkpoint();
      yield { type: "agent", run };

      let outcome = yield* execute(call, stage);
      if (stage.status === "running") stage.status = "complete";
      if (
        outcome.ok !== false &&
        !WRITE_TOOL_NAMES.has(call.name) &&
        JSON.stringify(outcome).length > TOOL_RECEIPT_LIMIT + 3000
      ) {
        outcome = {
          ok: false,
          error: {
            code: "RESULT_TOO_LARGE",
            message: "目录结果过长，请减少 limit 或缩小检索范围。",
          },
        };
        stage.status = "error";
        stage.detail = "目录结果过长，请减少 limit 或缩小检索范围。";
      }
      checkpoint();
      yield { type: "agent", run };
      messages.push({
        role: "tool",
        toolCallId: call.id,
        toolError: stage.status === "error",
        content: JSON.stringify(outcome),
      });
    }
  }

  run.incomplete = Math.max(1, failures.size);
  run.summary = "本轮已达到处理步数上限。";
}
