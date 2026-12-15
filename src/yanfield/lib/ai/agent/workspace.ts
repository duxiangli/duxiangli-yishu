import type { AssembledMemoryContext, ContextConfig, Novel } from "@/lib/types";
import type { z } from "zod";
import type { readSchema, searchSchema } from "./tools";
import { flattenChapters, isAiVisibleAtChapter } from "@/lib/ai/context";
import { ApiError } from "@/lib/api-utils";
import { hasBookMemoryDb } from "@/lib/memory/db";
import { searchMemoryChapters } from "@/lib/memory/repo";
import * as repo from "@/lib/repo";
import { candidateContext } from "./context";
import { chapterReadPage, TOOL_RECEIPT_LIMIT } from "./read-page";
import { patchSchemas } from "./schema";
import { visibleEntity } from "./store";
import { ENTITY_LABEL, isChapterOperation, type AgentRequest, type AgentRun, type EntityKind, type Fields } from "./types";

type Range = [number, number];
type ReadBody = { content: string; ranges: Range[] };

interface SearchRow {
  id: string;
  title: string;
  aliases: string[];
  matchedBy?: string;
  volumeId?: unknown;
  orderIndex?: unknown;
  words?: unknown;
  summaryPreview?: string;
  archiveStatus?: string;
}

function normalizeTerm(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

function mergeRanges(previous: Range[], start: number, end: number): Range[] {
  const all = [...previous, [start, end] as Range].sort((left, right) => left[0] - right[0]);
  const output: Range[] = [];
  for (const interval of all) {
    const last = output.at(-1);
    if (last && interval[0] <= last[1]) {
      last[1] = Math.max(last[1], interval[1]);
    } else {
      output.push([interval[0], interval[1]]);
    }
  }
  return output;
}

function summaryOfRow(entry: { identity?: unknown; summary?: unknown; description?: unknown }): string | undefined {
  if ("identity" in entry) return entry.identity as string;
  if ("summary" in entry) return entry.summary as string;
  if ("description" in entry) return entry.description as string;
  return undefined;
}

function describeEntry(entry: Fields, normalizedQuery: string, matchMode: string): SearchRow | null {
  const heading = String(("name" in entry ? entry.name : entry.title) ?? "");
  const aliases =
    "aliases" in entry && Array.isArray(entry.aliases) ? (entry.aliases as string[]) : [];
  const summary = summaryOfRow(entry);
  const titleMatched = [heading, ...aliases].some((candidate) =>
    normalizeTerm(String(candidate)).includes(normalizedQuery),
  );
  const summaryMatched = Boolean(summary && normalizeTerm(summary).includes(normalizedQuery));
  if (normalizedQuery && !titleMatched && !(matchMode === "title-or-summary" && summaryMatched)) {
    return null;
  }
  const row: SearchRow = {
    id: String(entry.id),
    title: heading,
    aliases: aliases.slice(0, 5),
  };
  if (normalizedQuery) {
    row.matchedBy = titleMatched ? "title-or-alias" : "summary";
  }
  if ("volumeId" in entry) {
    row.volumeId = entry.volumeId;
    row.orderIndex = entry.orderIndex;
    row.words = entry.wordCount;
  }
  if (summary !== undefined) row.summaryPreview = summary.slice(0, 150);
  return row;
}

function shapeOfRead(row: Fields, kind: string, id: string, source: string): Fields {
  const shaped: Fields = { ...row, id, source, materialKind: kind };
  return shaped;
}

export function openWorkspace(
  book: Novel,
  req: AgentRequest,
  cfg: ContextConfig,
  runRecord: AgentRun,
  priorRun?: AgentRun,
  memoryCtx?: AssembledMemoryContext,
) {
  const orderedChapters = flattenChapters(book.id, false);
  const chapterIndex = orderedChapters.find((entry) => entry.chapter.id === runRecord.chapterId)?.index ?? null;
  const observed = new Map<string, Fields | null>();
  const materials = new Map<string, unknown>();
  const chapterPages = new Map<string, number>();
  const readBodies = new Map<string, ReadBody>();

  const kindSwitches: Partial<Record<EntityKind, boolean>> = {
    character: cfg.includeCharacters,
    world: cfg.includeWorld,
    location: cfg.includeWorld,
    foreshadow: cfg.includeForeshadows,
    outline: cfg.includeNovelOutline,
    "volume-outline": cfg.includeVolumeOutline,
    blueprint: cfg.includeChapterBlueprint,
  };

  function isMentioned(kind: string, id: string): boolean {
    const mentions = req.mentions ?? [];
    for (const mention of mentions) {
      if (mention.type === kind && mention.id === id) return true;
    }
    return false;
  }

  function assertPermitted(kind: EntityKind, id?: string): void {
    if (kindSwitches[kind] !== false) return;
    if (id && isMentioned(kind, id)) return;
    throw new Error("该类资料已在上下文设置中关闭，请开启或明确引用后再读");
  }

  function findPending(kind: EntityKind, id: string) {
    const queues = [runRecord.changes, priorRun?.changes ?? []];
    for (const queue of queues) {
      for (const item of queue) {
        if (item.state !== "pending") continue;
        if (item.id !== id || item.kind !== kind) continue;
        if (isChapterOperation(item)) continue;
        return item;
      }
    }
    return undefined;
  }

  function pendingChapterDraft(id: string): Fields | undefined {
    for (const item of runRecord.changes) {
      if (item.state !== "pending" || !item.chapterBatch) continue;
      const entry = item.chapterBatch.entries.find((candidate) => candidate.before.id === id);
      if (entry) return { ...entry.after, pendingBatch: true };
    }
    const prose = runRecord.changes.find(
      (item) =>
        item.state === "pending" &&
        item.kind === "chapter" &&
        item.targetId === id &&
        !item.op &&
        typeof item.after.content === "string" &&
        !isChapterOperation(item),
    );
    return prose ? { ...prose.after, pendingProse: true } : undefined;
  }

  function reviewedBody(id: string): string | undefined {
    const draft = pendingChapterDraft(id);
    const cached = observed.get(`chapter:${id}`);
    const current = String(draft?.content ?? cached?.content ?? "");
    const body = readBodies.get(id);
    if (!body || body.content !== current) return undefined;
    const coveredThrough = chapterPages.get(id);
    return coveredThrough !== undefined && coveredThrough >= current.length ? current : undefined;
  }

  function readEntityRow(kind: EntityKind, id: string): Fields | null {
    assertPermitted(kind, id);

    const draft = findPending(kind, id);
    if (draft) {
      const pendingRow = candidateContext(draft);
      pendingRow.id = id;
      pendingRow.targetId = draft.targetId;
      pendingRow.pendingDelete = Boolean(draft.op);
      pendingRow.source = "pending";
      observed.set(`${kind}:${id}`, pendingRow);
      return pendingRow;
    }

    let blocksBlueprint = false;
    if (kind === "blueprint") {
      blocksBlueprint = runRecord.changes.some(
        (item) =>
          item.state === "pending" &&
          item.kind === "chapter" &&
          item.id === id &&
          !item.targetId,
      );
    }
    if (blocksBlueprint) {
      observed.set(`blueprint:${id}`, null);
      return null;
    }

    const explicit = isMentioned(kind, id);
    const saved = visibleEntity(kind, id, book.id, chapterIndex, explicit);
    observed.set(`${kind}:${id}`, saved);
    if (!saved) return null;

    const snapshot = req.snapshot;
    const draftChapter = kind === "chapter" ? pendingChapterDraft(id) : undefined;
    let entry: Fields;
    if (draftChapter) {
      entry = Object.assign({}, saved, draftChapter, { source: "pending" });
    } else if (snapshot && snapshot.kind === kind && snapshot.id === id) {
      const allowed: Fields = {};
      const schemaShape = patchSchemas[kind].shape;
      for (const key of Object.keys(snapshot.fields)) {
        if (Object.hasOwn(schemaShape, key)) allowed[key] = snapshot.fields[key];
      }
      entry = Object.assign({}, saved, allowed, { source: "workspace-draft" });
    } else {
      entry = saved;
    }

    const known = runRecord.references.some(
      (reference) => reference.kind === kind && reference.id === id,
    );
    if (!known) {
      const label = entry.title || entry.name || ENTITY_LABEL[kind];
      runRecord.references.push({ kind, id, title: String(label) });
    }
    materials.set(`${kind}:${id}`, entry);
    return entry;
  }

  function listCards(kind: "character" | "world" | "location" | "foreshadow") {
    let rows;
    switch (kind) {
      case "character":
        rows = repo.listCharacters(book.id);
        break;
      case "world":
        rows = repo.listWorld(book.id);
        break;
      case "location":
        rows = repo.listLocations(book.id);
        break;
      default:
        rows = repo.listForeshadows(book.id);
        break;
    }
    return rows.filter((entry) => {
      const explicit = isMentioned(kind, entry.id);
      if (!kindSwitches[kind] && !explicit) return false;
      if (!("aiVisible" in entry)) return true;
      return isAiVisibleAtChapter(entry, chapterIndex, explicit);
    });
  }

  function searchCatalog({
    kind: requestedKind,
    query: rawQuery,
    match: matchMode,
    offset: startOffset,
    limit: pageSize,
  }: z.infer<typeof searchSchema>) {
    if (!requestedKind) {
      const volumes = repo.listVolumes(book.id);
      const currentEntry = orderedChapters.find((entry) => entry.chapter.id === runRecord.chapterId);
      let currentChapter: { id: string; title: string; volumeId: string | null } | undefined;
      let nextChapter: { id: string; title: string; volumeId: string | null } | undefined;
      if (currentEntry) {
        currentChapter = {
          id: currentEntry.chapter.id,
          title: currentEntry.chapter.title,
          volumeId: currentEntry.chapter.volumeId,
        };
        const nextEntry = orderedChapters.find((entry) => entry.index === currentEntry.index + 1);
        if (nextEntry) {
          nextChapter = {
            id: nextEntry.chapter.id,
            title: nextEntry.chapter.title,
            volumeId: nextEntry.chapter.volumeId,
          };
        }
      }
      const windowEnd = startOffset + pageSize;
      const volumePage = volumes.slice(startOffset, windowEnd).map((volume) => ({
        id: volume.id,
        title: volume.title,
      }));
      return {
        book: {
          id: book.id,
          title: book.title,
          synopsis: book.synopsis.slice(0, 500),
          pov: book.pov,
        },
        volumes: volumePage,
        nextOffset: windowEnd < volumes.length ? windowEnd : null,
        chapterCount: orderedChapters.length,
        currentChapter,
        nextChapter,
      };
    }

    const normalizedQuery = normalizeTerm(rawQuery ?? "");
    const rows =
      requestedKind === "chapter"
        ? orderedChapters.map((entry) => entry.chapter as unknown as Fields)
        : listCards(requestedKind);
    let archives: Map<string, string> | undefined;
    if (requestedKind === "chapter" && cfg.includeArchives && chapterIndex !== null) {
      archives = new Map();
      for (const archive of repo.listArchives(book.id)) {
        archives.set(String(archive.chapterId), archive.status);
      }
    }

    const matches: SearchRow[] = [];
    for (const entry of rows) {
      const row = describeEntry(entry as Fields, normalizedQuery, matchMode);
      if (row) matches.push(row);
    }

    const items: SearchRow[] = [];
    for (const row of matches.slice(startOffset, startOffset + pageSize)) {
      const ref = archives
        ? orderedChapters.find((entry) => entry.chapter.id === row.id)
        : undefined;
      if (ref && archives && chapterIndex !== null && ref.index < chapterIndex) {
        items.push({
          ...row,
          archiveStatus: archives.get(row.id) ?? "missing",
        });
      } else {
        items.push({ ...row });
      }
    }

    const memoryEligible =
      requestedKind === "chapter" && Boolean(rawQuery?.trim()) && hasBookMemoryDb(book.id);
    if (!memoryEligible) {
      return {
        items,
        total: matches.length,
        match: matchMode,
        nextOffset: startOffset + pageSize < matches.length ? startOffset + pageSize : null,
      };
    }

    const hits = searchMemoryChapters(book.id, rawQuery!.trim(), pageSize);
    const seenIds = new Set(items.map((item) => item.id));
    for (const hit of hits) {
      if (seenIds.has(hit.chapterId)) continue;
      seenIds.add(hit.chapterId);
      const ref = orderedChapters.find((entry) => entry.chapter.id === hit.chapterId);
      const memoryRow: SearchRow = {
        id: hit.chapterId,
        title: hit.title,
        aliases: [],
        matchedBy: hit.matchMode === "fts5" ? "memory-fts5" : "memory-like",
        summaryPreview: hit.snippet.slice(0, 180),
      };
      if (ref) {
        memoryRow.volumeId = ref.chapter.volumeId;
        memoryRow.orderIndex = ref.chapter.orderIndex;
        memoryRow.words = ref.chapter.wordCount;
      }
      items.push(memoryRow);
    }
    return {
      items: items.slice(0, pageSize),
      total: Math.max(matches.length, items.length),
      match: matchMode,
      nextOffset: startOffset + pageSize < matches.length ? startOffset + pageSize : null,
    };
  }

  function readPaged({
    kind,
    id,
    offset,
    limit,
    field,
  }: z.infer<typeof readSchema>): Fields {
    let row: Fields | null;
    if (kind === "archive") {
      const chapterId = repo.getArchive(id)?.chapterId ?? id;
      const chapterEntry = orderedChapters.find((entry) => entry.chapter.id === chapterId);
      const archive = chapterEntry && repo.getArchiveByChapter(chapterEntry.chapter.id);
      const explicit =
        isMentioned("archive", id) || Boolean(archive && isMentioned("archive", archive.id));
      if (!explicit && !cfg.includeArchives) {
        throw new ApiError("故事档案已在上下文设置中关闭", 400);
      }
      if (!chapterEntry) {
        throw new ApiError("档案查询需要本作品的章节 ID，请从章节目录选择", 400);
      }
      const futureChapter = chapterIndex === null || chapterEntry.index >= chapterIndex;
      if (futureChapter && !explicit) {
        throw new ApiError("不能读取当前章节及之后的故事档案", 400);
      }
      const archiveTitle = chapterEntry.chapter.title;
      if (!archive) return { kind, id, chapterId, title: archiveTitle, missing: true };
      row = Object.assign({}, archive, { title: archiveTitle }) as unknown as Fields;
      materials.set(`archive:${id}`, row);
    } else {
      row = readEntityRow(kind, id);
    }

    if (!row) {
      const missing: Fields = { kind, id, missing: true };
      if (kind === "blueprint" || kind === "outline" || kind === "volume-outline") {
        missing.canWrite = true;
      }
      return missing;
    }
    if (field && !Object.hasOwn(row, field)) throw new Error("此资料没有指定字段");

    const source = typeof row.source === "string" ? row.source : "saved";
    const full = shapeOfRead(row, kind, id, source);
    const contentFits =
      typeof row.content !== "string" || row.content.length <= limit;
    const canReturnWhole =
      !field &&
      kind !== "chapter" &&
      offset === 0 &&
      contentFits &&
      JSON.stringify(full).length <= TOOL_RECEIPT_LIMIT;
    if (canReturnWhole) return full;

    const contentKey = field ?? (kind === "archive" ? "chapterSummary" : "content");
    const remainingKeys = Object.keys(row).filter((key) => key !== "source");
    if (!Object.hasOwn(row, contentKey)) {
      const indexCard: Fields = {
        id,
        title: row.title ?? row.name,
        source,
        materialKind: kind,
        fields: remainingKeys,
        nextOffset: null,
      };
      return indexCard;
    }

    const rawBody = row[contentKey];
    const content = typeof rawBody === "string" ? rawBody : JSON.stringify(rawBody);
    const { content: _omittedBody, ...rest } = row;
    const pageInput: Fields = {
      id,
      title: row.title ?? row.name,
      wordCount: row.wordCount,
      source,
      materialKind: kind,
      chapterId: row.chapterId,
      content,
    };
    if (kind === "chapter" && !field) {
      for (const key of Object.keys(rest)) pageInput[key] = rest[key];
    } else {
      pageInput.field = contentKey;
      pageInput.fields = remainingKeys;
    }
    const page = chapterReadPage(pageInput, offset, limit);

    if (kind === "chapter" && (!field || field === "content")) {
      const prior = readBodies.get(id);
      const kept =
        prior && prior.content === content && chapterPages.has(id) ? prior.ranges : [];
      const startAt = Number(page.contentOffset);
      const endAt = startAt + String(page.content).length;
      const ranges = mergeRanges(kept, startAt, endAt);
      let contiguous = 0;
      if (ranges.length && ranges[0][0] === 0) contiguous = ranges[0][1];
      readBodies.set(id, { content, ranges });
      chapterPages.set(id, contiguous);
      if (contiguous < content.length) {
        page.nextOffset = contiguous;
        page.truncated = true;
      } else {
        page.nextOffset = null;
        page.truncated = false;
      }
    }
    return page;
  }

  function titleOfOutline(kind: EntityKind, id: string): string {
    if (kind === "blueprint") {
      const entry = orderedChapters.find((item) => item.chapter.id === id);
      return entry ? entry.chapter.title : String(findPending("chapter", id)?.title ?? "");
    }
    if (kind === "volume-outline") {
      const volume = repo.getVolume(id);
      return volume ? volume.title : "";
    }
    if (kind === "outline") return book.title;
    return "";
  }

  return {
    outlineTitle: titleOfOutline,
    chapterIndex,
    chapters: orderedChapters,
    candidate: findPending,
    observed,
    materials,
    chapterPages,
    reviewedChapterBody: reviewedBody,
    permitted: assertPermitted,
    mentioned: isMentioned,
    read: readEntityRow,
    readPage: readPaged,
    search: searchCatalog,
    cards: listCards,
    memoryContext: memoryCtx,
  };
}

export type Workspace = ReturnType<typeof openWorkspace>;
