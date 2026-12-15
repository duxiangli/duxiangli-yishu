import { z } from "zod";
import { extractJson } from "@/lib/ai/prompts";
import type { AiMessage } from "@/lib/ai/provider";
import { stripHtml, uid } from "@/lib/ui/cn";
import {
  materialResultSchema,
  MATERIAL_PROMPT,
  prepareMaterial,
  type ExistingMaterial,
  type MaterialSource,
} from "./materials";
import { sameFields } from "./schema";
import { propose, readEntity, supersedeRun, validateLinks } from "./store";
import { cardKinds, itemSchema } from "./tools";
import { messageTokens, type Complete } from "./complete";
import type { AgentChange, AgentRequest, AgentRun, Fields } from "./types";
import type { Workspace } from "./workspace";

const CARD_KINDS = new Set(["character", "location", "world", "foreshadow"]);

function normalizedName(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase();
}

function displayName(fields: Fields): string {
  return String(fields.name ?? fields.title ?? "");
}

function requiresReadBeforeEdit(input: z.infer<typeof itemSchema>, workspace: Workspace, run: AgentRun, draft: ReturnType<Workspace["candidate"]>): boolean {
  const { kind, id } = input;
  if (!id) return false;
  if (workspace.observed.has(`${kind}:${id}`)) return false;
  if (kind === "blueprint" && input.sourceChapterId === id && !draft) return false;
  return Boolean(draft) || Boolean(readEntity(kind, id, run.novelId));
}

function verifyBlueprintSource(workspace: Workspace, sourceChapterId: string): void {
  const source = workspace.reviewedChapterBody(sourceChapterId);
  if (source === undefined) throw new Error("请按 nextOffset 读完当前章正文，再生成章纲");
  if (!stripHtml(source)) throw new Error("当前章节还没有可用于整理章纲的正文");
}

function verifyCitations(
  input: z.infer<typeof itemSchema>,
  run: AgentRun,
  workspace: Workspace,
): AgentChange["evidence"] {
  if (!("evidence" in input) || !input.evidence) return undefined;
  return input.evidence.map((citation) => {
    const source = workspace.observed.get(`chapter:${citation.sourceId}`);
    const supportedField = Object.hasOwn(input.fields, citation.field);
    if (!source || !supportedField || !stripHtml(String(source.content ?? "")).includes(citation.quote)) {
      throw new Error("引用必须来自已读取正文，并支持本次更新的字段");
    }
    const candidate = workspace.candidate("chapter", citation.sourceId);
    if (candidate && !run.changes.includes(candidate)) {
      throw new Error("这条资料依赖尚未确认的正文，请先审阅该正文");
    }
    return { ...citation, title: String(source.title ?? ""), candidate: Boolean(candidate) };
  });
}

function rejectDuplicateCard(
  input: z.infer<typeof itemSchema>,
  run: AgentRun,
  workspace: Workspace,
  actualId: string | null,
  draft: AgentChange | undefined,
  name: string,
): AgentChange | null {
  const { kind, id } = input;
  if (!CARD_KINDS.has(kind) || !name) return null;
  const comparable = normalizedName(name);
  const rowCollision = workspace
    .cards(kind as "character" | "location" | "world" | "foreshadow")
    .some((row) => row.id !== actualId && normalizedName("name" in row ? row.name : row.title) === comparable);
  const changeCollision = run.changes.some(
    (change) =>
      change !== draft &&
      change.state === "pending" &&
      change.kind === kind &&
      change.targetId !== actualId &&
      normalizedName(change.title) === comparable,
  );
  if (rowCollision || changeCollision) throw new Error("已存在同名资料，请先用 search 确认对象");
  if (id) return null;
  const sameName = run.changes.find(
    (change) =>
      change.kind === kind && !change.targetId && change.state === "pending" && normalizedName(change.title) === comparable,
  );
  if (!sameName) return null;
  if (sameFields(sameName.after, input.fields)) return sameName;
  throw new Error("已有同名待审阅候选，请读取候选后使用其 ID 修改");
}

export function stageFields(
  input: z.infer<typeof itemSchema>,
  reason: string,
  run: AgentRun,
  workspace: Workspace,
  prior?: AgentRun,
) {
  const { kind, id, fields } = input;
  const key = `${kind}:${id}`;
  workspace.permitted(kind, id);
  const draft = id ? workspace.candidate(kind, id) : undefined;
  const copiedFromPrior = Boolean(draft && prior?.changes.includes(draft));
  const actualId = draft ? draft.targetId : id ?? null;

  if (requiresReadBeforeEdit(input, workspace, run, draft)) throw new Error("修改前请先读取目标对象");
  if (draft?.op === "delete") throw new Error("这张资料已有待确认的删除；如需改为修改，请先丢弃删除候选");
  if (copiedFromPrior && draft?.evidence?.some((evidence) => evidence.candidate)) {
    throw new Error("这条资料依赖尚未确认的正文，请先审阅该正文");
  }
  if (kind === "blueprint" && input.sourceChapterId) verifyBlueprintSource(workspace, input.sourceChapterId);
  validateLinks(kind, fields, run.novelId, actualId);

  const cited = verifyCitations(input, run, workspace);
  const name = displayName(fields);
  const existingSame = rejectDuplicateCard(input, run, workspace, actualId, draft, name);
  if (existingSame) return existingSame;

  const inherited =
    copiedFromPrior && draft ? ({ ...structuredClone(draft), id: uid("change") } as AgentChange) : undefined;
  if (inherited) run.changes.push(inherited);
  try {
    const change = propose(
      run,
      kind,
      actualId,
      fields,
      reason,
      draft?.title ?? (name || undefined),
      { chapterIndex: workspace.chapterIndex, explicitlyReferenced: Boolean(id && workspace.mentioned(kind, id)) },
      false,
    );
    if (id && !draft) change.before = workspace.observed.get(key) ?? null;
    if (!change.title && actualId) change.title = workspace.outlineTitle(kind, actualId);
    if (name) change.title = name;
    if (cited) {
      const kept = (change.evidence ?? []).filter(
        (item) => !cited.some((citation) => citation.field === item.field),
      );
      change.evidence = [
        ...kept,
        ...cited.filter((item) => item.field !== undefined && Object.hasOwn(change.after, item.field)),
      ];
    }
    if (copiedFromPrior && prior && draft) supersedeRun(run, prior, [draft.id]);
    return change;
  } catch (error) {
    if (inherited) run.changes = run.changes.filter((change) => change.id !== inherited.id);
    throw error;
  }
}

function collectMaterialSources(run: AgentRun, changeIds: Set<string>): MaterialSource[] {
  const sources: MaterialSource[] = [];
  for (const change of run.changes) {
    if (!changeIds.has(change.id) || change.state !== "pending") continue;
    sources.push({
      id: change.id,
      title: change.title,
      text: stripHtml(String(change.after.content)),
      candidate: true,
    });
  }
  return sources;
}

function permittedCardKinds(workspace: Workspace) {
  return cardKinds.filter((kind) => {
    try {
      workspace.permitted(kind);
      return true;
    } catch {
      return false;
    }
  });
}

function existingMaterials(run: AgentRun, workspace: Workspace, allowedKinds: readonly string[]): ExistingMaterial[] {
  const rows: ExistingMaterial[] = [];
  for (const kind of allowedKinds) {
    for (const row of workspace.cards(kind as "character" | "world" | "location" | "foreshadow")) {
      rows.push({ kind: kind as ExistingMaterial["kind"], id: row.id, fields: { ...row } });
    }
  }
  for (const change of run.changes) {
    if (change.state !== "pending") continue;
    const kind = allowedKinds.find((candidate) => candidate === change.kind);
    if (!kind) continue;
    const target = rows.find((row) => row.kind === kind && change.targetId && row.id === change.targetId);
    if (target) target.fields = { ...target.fields, ...change.after };
    else rows.push({ kind: kind as ExistingMaterial["kind"], id: null, fields: { ...change.before, ...change.after } });
  }
  return rows;
}

async function requestCards(
  input: AiMessage[],
  complete: Complete,
): Promise<z.infer<typeof materialResultSchema> | undefined> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let raw = "";
    for await (const chunk of complete(input, { structured: true })) {
      if (chunk.type === "delta") raw += chunk.text;
    }
    const parsed = materialResultSchema.safeParse(extractJson(raw));
    if (parsed.success) return parsed.data;
    input.push({
      role: "user",
      content: "请按 cards、kind、fields、evidence 格式返回 JSON，每条证据必须含 field、sourceId、quote。",
    });
  }
  return undefined;
}

function alreadyProposed(run: AgentRun, prepared: ReturnType<typeof prepareMaterial>, accepted: AgentChange[]): boolean {
  return run.changes.some(
    (change) =>
      change.kind === prepared.kind &&
      change.state === "pending" &&
      (prepared.targetId ? change.targetId === prepared.targetId : change.title === prepared.title) &&
      !accepted.includes(change),
  );
}

/** The evidence pass fills empty fields and keeps a verifiable link to the source text. */
export async function organizeNotes(
  run: AgentRun,
  workspace: Workspace,
  request: AgentRequest,
  complete: Complete,
  budget: number,
  changeIds: Set<string>,
  signal?: AbortSignal,
) {
  const sources = collectMaterialSources(run, changeIds);
  const allowedKinds = permittedCardKinds(workspace);
  if (sources.length === 0 || allowedKinds.length === 0) {
    throw new Error("没有可用于整理的正文或已启用的资料类型");
  }
  const existing = existingMaterials(run, workspace, allowedKinds);
  const input: AiMessage[] = [
    { role: "system", content: MATERIAL_PROMPT },
    { role: "user", content: JSON.stringify({ authorRequest: request.message, sources, existing, allowedKinds }) },
  ];
  if (budget > 0) {
    const size = input.reduce((sum, message) => sum + messageTokens(message), 0);
    if (size > budget) throw new Error("资料整理材料超过预算，本轮正文已保留，可引用单章继续整理");
  }
  const parsed = await requestCards(input, complete);
  if (!parsed) throw new Error("资料整理未返回有效结构，正文候选已保留");
  signal?.throwIfAborted();

  const changes: AgentChange[] = [];
  let skipped = 0;
  for (const item of parsed.cards) {
    try {
      workspace.permitted(item.kind);
      const prepared = prepareMaterial(item, sources, existing);
      if (Object.keys(prepared.fields).length === 0) continue;
      if (alreadyProposed(run, prepared, changes)) continue;
      validateLinks(prepared.kind, prepared.fields, run.novelId, prepared.targetId);
      const change = propose(
        run,
        prepared.kind,
        prepared.targetId,
        prepared.fields,
        "依据正文整理，仅补充有依据的资料",
        prepared.title,
        { chapterIndex: workspace.chapterIndex, explicitlyReferenced: false },
        false,
      );
      change.evidence = [...(change.evidence ?? []), ...prepared.evidence];
      const row = existing.find(
        (entry) =>
          entry.kind === prepared.kind &&
          (prepared.targetId ? entry.id === prepared.targetId : displayName(entry.fields) === prepared.title),
      );
      if (row) row.fields = { ...row.fields, ...prepared.fields };
      else existing.push({ kind: prepared.kind, id: null, fields: prepared.fields });
      if (!changes.includes(change)) changes.push(change);
    } catch {
      skipped += 1;
    }
  }
  return { changes, skipped };
}
