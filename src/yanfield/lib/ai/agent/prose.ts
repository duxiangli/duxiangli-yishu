import { z } from "zod";
import * as repo from "@/lib/repo";
import { extractJson, renderTemplate, resolvePreset, styleAssetsPrompt } from "@/lib/ai/prompts";
import { countWords, stripHtml, uid } from "@/lib/ui/cn";
import type { AiStreamEvent, ContextConfig, Novel } from "@/lib/types";
import { candidateContext, writerMessages, type WriterContext } from "./context";
import { messageTokens, type Complete } from "./complete";
import { applyProsePatches, editProse, prepareProseEdit, writerPlainText } from "./prose-edit";
import { guardCandidateProseForReview } from "./prose-purity-gate";
import { proseHtml } from "./schema";
import { propose, supersedeRun, validateLinks } from "./store";
import { streamThoughts } from "./thoughts";
import type { proseSchema } from "./tools";
import type { AgentChange, AgentRequest, AgentRun, Fields } from "./types";
import type { Workspace } from "./workspace";
import { listChapterLocks } from "@/lib/locks/repo";
import { selectionTouchesLock } from "@/lib/locks/guard";
import { hasResidualLockToken, maskLockedText, restoreLockedText } from "@/lib/locks/mask";
import { getMemeCandidatesForInjection } from "@/lib/memes/repo";
import { buildMemePromptSection } from "@/lib/memes/prompt";

const GENERATION_CAP = 6;
const TAIL_PREVIEW_CHARS = 2800;
const SELECTION_CONTEXT_CHARS = 600;
const DEFAULT_PROSE_WORDS = 2000;
const SHORT_WRITE_LIMIT = 800;
const REPLACEMENT_SCHEMA = z
  .object({
    replacements: z.array(
      z
        .object({
          id: z.number().int(),
          text: z
            .string()
            .trim()
            .min(1)
            .refine((text) => !/[\r\n\u2028\u2029]|<\/?[a-z][^>]*>/i.test(text)),
        })
        .strict(),
    ),
  })
  .strict();

function fail(message: string): never {
  throw new Error(message);
}

type EditInput = z.infer<typeof proseSchema>;

function resolveWritingTarget(
  novel: Novel,
  input: EditInput,
  request: AgentRequest,
  run: AgentRun,
  workspace: Workspace,
  proseSelection: string | undefined,
  previous: AgentRun | undefined,
) {
  const { id, mode } = input;
  const draft = id ? workspace.candidate("chapter", id) : undefined;
  const copiedPrior = Boolean(draft && previous?.changes.includes(draft));
  const candidate = copiedPrior
    ? ({ ...structuredClone(draft), id: uid("change") } as AgentChange)
    : draft;
  const actualId = candidate?.targetId ?? (candidate ? null : id ?? null);
  const seen = id ? workspace.observed.get(`chapter:${id}`) : undefined;
  if (draft && !seen) fail("修改前请先读取目标对象");

  if (request.writingPreset) {
    const expectedMode = request.writingPreset === "continue" ? "append" : "selection";
    if (mode !== expectedMode || id !== run.chapterId) {
      fail(request.writingPreset === "continue" ? "请对当前章节使用 append 模式" : "请对当前章节使用 selection 模式");
    }
  }
  if (mode === "selection" && (!proseSelection || !actualId || actualId !== run.chapterId || candidate)) {
    fail("当前没有对应章节的选区，请选择后重试");
  }
  if (id && !candidate && !seen && !(id === run.chapterId && (mode === "selection" || mode === "append"))) {
    fail("改正文前请先读取目标章节");
  }
  const source = candidate ? candidateContext(candidate) : seen ?? (id ? workspace.read("chapter", id) : null);
  if (!id && mode === "rewrite") {
    validateLinks("chapter", { volumeId: input.volumeId }, novel.id, null);
    const targetVolume = input.volumeId ?? null;
    if (
      input.title &&
      workspace.chapters.some(
        ({ chapter }) => chapter.title === input.title && chapter.volumeId === targetVolume,
      )
    ) {
      fail("章节标题或序号已被占用");
    }
  }
  if (id && !source) fail("要修改的对象不存在");
  return { draft, copiedPrior, candidate, actualId, seen, source };
}

function activeLocks(actualId: string | null) {
  return actualId ? listChapterLocks(actualId).filter((lock) => lock.status === "active") : [];
}

function enforceLockRules(
  input: EditInput,
  proseSelection: string | undefined,
  locks: ReturnType<typeof activeLocks>,
): void {
  if (input.mode === "selection" && proseSelection && selectionTouchesLock(proseSelection, locks)) {
    fail("选区包含锁定金句，请先解锁或缩小选区");
  }
  if (
    input.mode === "patch" &&
    locks.some((lock) =>
      input.edits.some((edit) => edit.original.includes(lock.quote) && !edit.replacement.includes(lock.quote)),
    )
  ) {
    fail("补丁会修改锁定金句，请先解锁或调整范围");
  }
}

function featuredPreset(
  mode: EditInput["mode"],
  novel: Novel,
  request: AgentRequest,
  workspace: Workspace,
  config: ContextConfig,
  run: AgentRun,
  input: EditInput,
  writerSource: unknown,
  proseSelection: string | undefined,
  appendBase: string,
  words: number,
  minimumWords: number | undefined,
  actualId: string | null,
  selectedEdit: ReturnType<typeof prepareProseEdit> | undefined,
  locks: ReturnType<typeof activeLocks>,
  chapterTitle: string | undefined,
) {
  const feature =
    mode === "append"
      ? "continue"
      : mode === "selection" && request.writingPreset !== "continue"
        ? request.writingPreset
        : undefined;
  const preset = feature && resolvePreset(feature, repo.listPresets(novel.id), undefined, request.locale);
  const presetVars: Record<string, string | number | null | undefined> = {
    words,
    ratio: 1.6,
    message: request.message,
    instruction: input.instruction,
    selection: proseSelection,
    chapterTitle,
    tail: mode === "append" ? stripHtml(appendBase).slice(-TAIL_PREVIEW_CHARS) : undefined,
    chapterGoal: actualId
      ? String((workspace.materials.get(`blueprint:${actualId}`) as Fields | undefined)?.goal ?? "")
      : undefined,
  };
  return { preset, presetVars, feature };
}

function memeSectionFor(
  novel: Novel,
  request: AgentRequest,
  locks: ReturnType<typeof activeLocks>,
): string {
  const settings = repo.getSettings();
  const injection = request.memes;
  const candidates = injection?.ids.length
    ? getMemeCandidatesForInjection({ ids: injection.ids, novelId: novel.id })
    : [];
  if (!candidates.length) return "";
  const subject = injection?.characterId ? repo.getCharacter(injection.characterId) : undefined;
  const section = buildMemePromptSection({
    candidates,
    intensity: injection?.intensity ?? settings.memes.defaultIntensity,
    adaptation: injection?.adaptation ?? settings.memes.defaultAdaptation,
    character: subject
      ? { name: subject.name, identity: subject.identity, speechStyle: subject.speechStyle }
      : null,
    lockQuotes: locks.map((lock) => lock.quote),
    budgetChars: settings.memes.promptBudget,
  });
  return section.text;
}

function writerInputFor(
  novel: Novel,
  request: AgentRequest,
  config: ContextConfig,
  workspace: Workspace,
  run: AgentRun,
  input: EditInput,
  writerSource: unknown,
  proseSelection: string | undefined,
  appendDraft: string | undefined,
  words: number,
  minimumWords: number | undefined,
  actualId: string | null,
  selectedEdit: ReturnType<typeof prepareProseEdit> | undefined,
  locks: ReturnType<typeof activeLocks>,
  preset: ReturnType<typeof featuredPreset>["preset"],
  presetVars: Record<string, string | number | null | undefined>,
): WriterContext {
  const pendingNotes = run.changes
    .filter((change) => change.kind !== "chapter" && change.state === "pending")
    .map((change) => ({ kind: change.kind, ...change.after }));
  return {
    style: config.includeStyleGuide ? novel.styleGuide : "",
    customInstruction: config.customInstruction,
    forbiddenWords: novel.forbiddenWords,
    styleAssets: styleAssetsPrompt(repo.getSettings()),
    materials: [...workspace.materials.entries()],
    currentKey: actualId ? `chapter:${actualId}` : undefined,
    current: writerSource,
    request: request.message,
    instruction: input.instruction,
    words,
    minimumWords,
    mode: input.mode as WriterContext["mode"],
    appendDraft,
    selection: selectedEdit?.fragments,
    changes: pendingNotes,
    locks: locks.map((lock) => lock.quote),
    memeText: memeSectionFor(novel, request, locks),
    memoryConstraintBlock: workspace.memoryContext?.systemConstraintBlock,
    memoryContextMarkdown: workspace.memoryContext?.contextBlocksMarkdown,
    preset: preset
      ? {
          system: renderTemplate(preset.systemPrompt, presetVars),
          user: renderTemplate(preset.userTemplate, presetVars),
        }
      : undefined,
  };
}

export function proseEditor(
  novel: Novel,
  request: AgentRequest,
  config: ContextConfig,
  run: AgentRun,
  workspace: Workspace,
  complete: Complete,
  budget: number,
  previous?: AgentRun,
  signal?: AbortSignal,
) {
  const appendBases = new Map<string, string>();
  const material = workspace.materials;
  let generations = 0;

  return async function* edit(input: EditInput): AsyncGenerator<AiStreamEvent, Fields> {
    const { id, mode, instruction } = input;
    const proseSelection = config.includeSelection ? request.selection : undefined;
    const target = resolveWritingTarget(novel, input, request, run, workspace, proseSelection, previous);
    const { draft, copiedPrior, candidate, actualId, seen, source } = target;
    const locks = activeLocks(actualId);
    enforceLockRules(input, proseSelection, locks);
    const sourceHtmlPrefix = String(source?.content ?? "");
    if (
      mode === "rewrite" &&
      id &&
      stripHtml(sourceHtmlPrefix) &&
      (workspace.chapterPages.get(id) ?? 0) < sourceHtmlPrefix.length
    ) {
      fail("改写整章前请按 nextOffset 读完正文");
    }

    const proposedNewCount = run.changes.filter(
      (change) => change.kind === "chapter" && !change.targetId && change.state === "pending",
    ).length;
    const title =
      mode === "rewrite" && !actualId && !candidate
        ? input.title ?? `第 ${workspace.chapters.length + proposedNewCount + 1} 章`
        : String(source?.title ?? candidate?.title ?? "");
    if (mode !== "patch") {
      const ordinal = generations;
      generations += 1;
      if (ordinal >= GENERATION_CAP) fail("已达到本轮写作次数上限，请审阅现有候选");
    }
    const words =
      (mode === "patch" ? undefined : input.words) ??
      (mode === "selection" ? Math.max(1, countWords(proseSelection ?? "")) : DEFAULT_PROSE_WORDS);
    const targetWords = mode === "append" || mode === "rewrite" ? input.words : undefined;
    const minimumWords =
      mode === "append" || mode === "rewrite"
        ? input.minimumWords ?? (targetWords ? Math.ceil(targetWords * 0.85) : undefined)
        : undefined;
    const sourceHtml = String(source?.content ?? "");
    const selectedEdit =
      mode === "selection" ? prepareProseEdit(sourceHtml, proseSelection as string, request.selectionReference) : undefined;
    const priorAppendBase = draft && appendBases.get(draft.id);
    const appendBase = mode === "append" ? priorAppendBase ?? sourceHtml : "";
    const appendDraft =
      mode === "append" && priorAppendBase !== undefined ? sourceHtml.slice(appendBase.length) : undefined;
    const manuscript = stripHtml(sourceHtml);
    const lockMask = mode === "rewrite" && locks.length ? maskLockedText(manuscript, locks) : undefined;
    const selectionOffset =
      request.selectionReference?.from ?? (proseSelection ? manuscript.indexOf(proseSelection) : -1);
    let writerSource: unknown;
    if (mode === "append") {
      writerSource = { title: source?.title, content: stripHtml(appendBase).slice(-TAIL_PREVIEW_CHARS), wordCount: countWords(appendBase) };
    } else if (mode === "selection") {
      const selected: Fields = { title: source?.title, content: proseSelection };
      if (
        proseSelection &&
        selectionOffset >= 0 &&
        manuscript.slice(selectionOffset, selectionOffset + proseSelection.length) === proseSelection
      ) {
        selected.before = manuscript.slice(Math.max(0, selectionOffset - SELECTION_CONTEXT_CHARS), selectionOffset);
        selected.after = manuscript.slice(
          selectionOffset + proseSelection.length,
          selectionOffset + proseSelection.length + SELECTION_CONTEXT_CHARS,
        );
      }
      writerSource = selected;
    } else {
      writerSource = lockMask ? { ...(source ?? {}), content: lockMask.text } : source;
    }
    if (mode === "append" && actualId && config.includeChapterBlueprint && !material.has(`blueprint:${actualId}`)) {
      workspace.read("blueprint", actualId);
    }
    run.preview = "";

    let content = "";
    let generated = 0;
    if (mode === "patch") {
      // INVARIANT: chat reports / 0-patch runs must never enter revisedText or AgentReview
      for (const edit of input.edits) {
        const purity = guardCandidateProseForReview(edit.replacement);
        if (!purity.ok) fail(purity.result.reason ?? "补丁包含非小说正文内容，已拦截");
      }
      content = editProse(sourceHtml, input.edits);
      generated = input.edits.reduce((total, edit) => total + countWords(edit.replacement), 0);
    } else {
      const { preset, presetVars } = featuredPreset(
        mode,
        novel,
        request,
        workspace,
        config,
        run,
        input,
        writerSource,
        proseSelection,
        appendBase,
        words,
        minimumWords,
        actualId,
        selectedEdit,
        locks,
        typeof source?.title === "string" ? source.title : undefined,
      );
      const writer = writerMessages(
        writerInputFor(
          novel,
          request,
          config,
          workspace,
          run,
          input,
          writerSource,
          proseSelection,
          appendDraft,
          words,
          minimumWords,
          actualId,
          selectedEdit,
          locks,
          preset,
          presetVars,
        ),
      );
      const temperature = preset ? preset.temperature : undefined;
      if (budget > 0) {
        const used = writer.reduce((total, message) => total + messageTokens(message), 0);
        if (used > budget) fail("写作材料超过上下文预算，请提高预算或缩小范围");
      }
      const shortWrite = mode === "selection" || words <= SHORT_WRITE_LIMIT;
      if (selectedEdit) {
        const allowed = new Set(selectedEdit.fragments.map((fragment) => fragment.id));
        let revision: { patches: ReturnType<typeof selectedEdit.patches>; words: number } | undefined;
        let output = "";
        for (let attempt = 0; attempt < 2; attempt += 1) {
          output = "";
          const stream = streamThoughts(run, complete(writer, { shortWrite, structured: true, temperature }), true);
          for await (const chunk of stream) {
            if (chunk.type === "agent-thinking") yield chunk;
            if (chunk.type === "delta") output += chunk.text;
          }
          if (signal?.aborted) throw new DOMException("已停止", "AbortError");
          const parsed = REPLACEMENT_SCHEMA.safeParse(extractJson(output));
          if (parsed.success) {
            const replacements = new Map(parsed.data.replacements.map(({ id: fragmentId, text }) => [fragmentId, text]));
            const uniqueIds = replacements.size === parsed.data.replacements.length;
            const onlyAllowed = [...replacements.keys()].every((fragmentId) => allowed.has(fragmentId));
            if (uniqueIds && onlyAllowed) {
              const wordsTotal = [...replacements.values()].reduce((total, text) => total + countWords(text), 0);
              revision = { patches: selectedEdit.patches(replacements), words: wordsTotal };
              break;
            }
          }
          writer.push({
            role: "user",
            content: "按指定 JSON 格式返回替换文字。只使用 selection 中的编号，每个编号最多出现一次，文字不能包含换行或 HTML。",
          });
        }
        if (!revision) fail("修订未能保留原来的段落结构，请重试或缩小选区");
        if (revision.patches.length === 0) fail("内容没有变化");
        content = applyProsePatches(sourceHtml, revision.patches);
        generated = revision.words;
      } else {
        let best = "";
        let bestRaw = "";
        let output = "";
        for (let attempt = 0; attempt < 2; attempt += 1) {
          output = "";
          const stream = streamThoughts(run, complete(writer, { shortWrite, temperature }), true);
          for await (const chunk of stream) {
            if (chunk.type === "agent-thinking") yield chunk;
            if (chunk.type !== "delta") continue;
            output += chunk.text;
            if (attempt === 0) {
              run.preview += chunk.text;
              yield { type: "agent-preview", runId: run.id, text: chunk.text };
            }
          }
          signal?.throwIfAborted();
          const prose = writerPlainText(output);
          if (countWords(prose) > countWords(best)) {
            best = prose;
            bestRaw = output;
          }
          if (!minimumWords || countWords(best) >= minimumWords) break;
          if (attempt === 0 && best) {
            writer.push({ role: "assistant", content: best });
            writer.push({
              role: "user",
              content: JSON.stringify({
                actualWords: countWords(best),
                minimumWords,
                targetWords: words,
                instruction:
                  "上一稿没到字数。完整重写上一稿，把已写的场景展开到目标字数。保留作者要求的事实和顺序；只输出这次任务的完整正文，不输出字数或解释。",
              }),
            });
          }
        }
        if (!best) fail("模型未返回内容");
        const restored = lockMask ? restoreLockedText(best, lockMask) : best;
        if (lockMask && hasResidualLockToken(restored)) fail("模型输出损坏了锁定金句占位符，请重试");
        // INVARIANT: chat reports / 0-patch runs must never enter revisedText or AgentReview
        const purity = guardCandidateProseForReview(bestRaw, restored);
        if (!purity.ok) fail(purity.result.reason ?? "输出包含非小说正文汇报内容，已拦截");
        generated = countWords(restored);
        content = (mode === "append" ? appendBase : "") + proseHtml(restored);
      }
    }

    if (priorAppendBase !== undefined && !content.startsWith(priorAppendBase)) {
      fail("本轮为追加任务，不能改动原文，请只修订新增段落");
    }
    if (content === sourceHtml) fail("内容没有变化");
    signal?.throwIfAborted();
    const change =
      candidate ??
      propose(
        run,
        "chapter",
        actualId,
        actualId ? { content } : { title, content, volumeId: mode === "rewrite" ? input.volumeId ?? null : null },
        instruction,
        title,
        undefined,
        false,
      );
    if (candidate) change.after = { ...change.after, content };

    if (copiedPrior && previous && draft) {
      const dependents = previous.changes.filter(
        (child) =>
          child.state === "pending" &&
          (child.targetId === draft.id ||
            Boolean(child.evidence?.some((evidence) => evidence.candidate && evidence.sourceId === draft.id))),
      );
      const children = input.reviseDependentNotes ? dependents : [];
      const revisedManuscript = stripHtml(content);
      const missingQuote = children.some((child) =>
        child.evidence?.some((evidence) => evidence.sourceId === draft.id && !revisedManuscript.includes(evidence.quote)),
      );
      if (missingQuote) fail("修订后找不到候选资料引用的原文，请更新对应依据");
      const inherited = children.map((child) => {
        const draftCopy = { ...structuredClone(child), id: uid("change") } as AgentChange;
        if (draftCopy.targetId === draft.id) draftCopy.targetId = change.id;
        for (const evidence of draftCopy.evidence ?? []) {
          if (evidence.candidate && evidence.sourceId === draft.id) evidence.sourceId = change.id;
        }
        return draftCopy;
      });
      run.changes.push(change, ...inherited);
      try {
        if (dependents.length === 0 || input.reviseDependentNotes) {
          supersedeRun(run, previous, [draft.id, ...children.map((child) => child.id)]);
        }
      } catch (error) {
        run.changes.splice(-1 - inherited.length);
        throw error;
      }
    } else if (actualId && !candidate && source) {
      change.before = source;
    }
    if (mode === "append") appendBases.set(change.id, appendBase);
    workspace.chapterPages.delete(change.id);
    if (actualId) workspace.chapterPages.delete(actualId);
    run.preview = "";
    const result: Fields = {
      changeId: change.id,
      title,
      state: "pending",
      words: countWords(content),
      generatedWords: generated,
    };
    if (minimumWords) {
      result.minimumWords = minimumWords;
      result.targetWords = targetWords;
      result.mode = mode;
    }
    return result;
  };
}
