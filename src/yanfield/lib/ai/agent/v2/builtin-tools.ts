/**
 * A-2 9 项确定性内建写作工具（只读查库 + 写前节拍/锁金句校验提案）。
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { listChapterLockViews } from "@/lib/locks/repo";
import { listEntityAliases } from "@/lib/memory/aliases";
import { listConflicts } from "@/lib/memory/conflicts";
import { getBookMemoryDb, hasBookMemoryDb } from "@/lib/memory/db";
import { queryCharacterEpistemic, queryRelevantHooks, replayWorldState } from "@/lib/memory/replay";
import { searchMemoryChapters, stripHtmlToPlainText } from "@/lib/memory/repo";
import * as repo from "@/lib/repo"
import * as memeRepo from "@/lib/memes/repo"
import { collectChapterFactionTags } from "@/lib/memes/agent-context"
import { evaluateMemeReviewDiagnostics } from "@/lib/memes/review-diagnostics";
import { AgentToolError, type AgentToolRegistry } from "./registry";
import type { BeatPlanPayload, MemoryPatchProposal, TextPatchProposal } from "./types";
import { validatePatchProsePurity, type PatchProsePurityCheckResult } from "../prose-purity-gate";

export { validatePatchProsePurity, type PatchProsePurityCheckResult };

export const PATCH_ONLY_EMPTY_ANCHOR_ERROR =
  "拒绝提交：按诊断修改正文（patchOnly）严禁提交无定位锚点的新增正文补丁。跳过的条目、未改理由与核验结论请直接在最终文字回复中输出，不得调用 propose_text_patch 写入正文。";

/**
 * 作者可见性口径（与 lib/ai/context.ts / lib/ai/agent/store.ts 一致）：
 * aiVisible 必须为 true，且 revealAtChapter 已到当前章；当前章号未知时保持既有语义。
 */
function isEntityVisibleAt(
  item: { aiVisible?: boolean; revealAtChapter?: number | null },
  currentChapterSeq: number,
): boolean {
  if (item.aiVisible === false) return false;
  const reveal = item.revealAtChapter;
  if (typeof reveal !== "number") return true;
  if (!(currentChapterSeq > 0)) return true;
  return reveal <= currentChapterSeq;
}

/**
 * 记忆库 entities 表没有可见性列：按同 id / 同名的仓库记录裁决作者可见性。
 * 查不到记录（纯记忆实体）视为可见——作者没有为它设过隐藏开关。
 */
function findRepoEntityRecord(
  novelId: string,
  entityId: string | null,
  name: string,
): { aiVisible: boolean; revealAtChapter: number | null } | null {
  const needle = name.trim().toLowerCase();
  const match = (row: { id: string }, label: string) =>
    (entityId !== null && row.id === entityId) || (needle.length > 0 && label.trim().toLowerCase() === needle);
  const character = repo.listCharacters(novelId).find((row) => match(row, row.name));
  if (character) return character;
  const world = repo.listWorld(novelId).find((row) => match(row, row.title));
  if (world) return world;
  const location = repo.listLocations(novelId).find((row) => match(row, row.name));
  if (location) return location;
  return null;
}

/** 模型传入的章号一律硬钳制到当前章：读工具绝不能越过作者当前写作位置（防剧透 / 越权读后续章节）。 */
function clampChapterSeq(value: number, currentChapterSeq: number): number {
  if (!(currentChapterSeq > 0)) return value;
  return Math.min(value, currentChapterSeq);
}

/** 当前章号未提供时不做上限过滤（保持既有语义）。 */
function maxReadableSeq(currentChapterSeq: number): number {
  return currentChapterSeq > 0 ? currentChapterSeq : Number.POSITIVE_INFINITY;
}

function resolveEntityIdByNameOrId(novelId: string, nameOrId: string): string | null {
  const q = nameOrId.trim();
  if (!q) return null;
  if (hasBookMemoryDb(novelId)) {
    const db = getBookMemoryDb(novelId);
    const direct = db
      .prepare("SELECT id FROM entities WHERE id = ? OR LOWER(name) = LOWER(?) LIMIT 1")
      .get(q, q) as { id: string } | undefined;
    if (direct?.id) return direct.id;
    const aliases = listEntityAliases(novelId);
    const matchedAlias = aliases.find((a) => a.aliasText.toLowerCase() === q.toLowerCase());
    if (matchedAlias) return matchedAlias.entityId;
  }
  const chars = repo.listCharacters(novelId);
  const foundChar = chars.find(
    (c) =>
      c.id === q ||
      c.name.toLowerCase() === q.toLowerCase() ||
      c.aliases.some((a) => a.toLowerCase() === q.toLowerCase()),
  );
  if (foundChar) return foundChar.id;
  return null;
}

export function registerBuiltinWritingTools(registry: AgentToolRegistry): void {
  // 1. search_manuscript (read)
  registry.register({
    name: "search_manuscript",
    description: "按关键词检索全书正文（支持 >=3 字 FTS 与 1–2 字短词回退），返回命中章号、标题与摘录片段。",
    permission: "read",
    source: "builtin",
    jsonSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "检索关键词" },
        limit: { type: "number", description: "最多返回条数（1-10，默认 5）" },
      },
      required: ["query"],
    },
    inputSchema: z.object({
      query: z.string().trim().min(1).max(120),
      limit: z.number().int().min(1).max(10).optional(),
    }),
    execute: (args, ctx) => {
      const limit = args.limit ?? 5;
      const maxSeq = maxReadableSeq(ctx.currentChapterSeq);
      if (hasBookMemoryDb(ctx.novelId)) {
        const hits = searchMemoryChapters(ctx.novelId, args.query, limit).filter((h) => h.seqOrder <= maxSeq);
        if (hits.length > 0) {
          return {
            summary: `命中 ${hits.length} 章（关键词：${args.query}）`,
            hits: hits.map((h) => ({
              chapterId: h.chapterId,
              chapterSeq: h.seqOrder,
              title: h.title,
              snippet: h.snippet.slice(0, 320),
            })),
          };
        }
      }
      const chapters = repo.listChapters(ctx.novelId);
      const qLower = args.query.toLowerCase();
      const fallbackHits: Array<{ chapterId: string; chapterSeq: number; title: string; snippet: string }> = [];
      for (let i = 0; i < chapters.length; i += 1) {
        if (i + 1 > maxSeq) break; // 绝不检索作者当前写作位置之后的章节
        const ch = chapters[i];
        const plain = stripHtmlToPlainText(ch.content);
        const idx = plain.toLowerCase().indexOf(qLower);
        if (idx >= 0) {
          const start = Math.max(0, idx - 60);
          const end = Math.min(plain.length, idx + args.query.length + 140);
          fallbackHits.push({
            chapterId: ch.id,
            chapterSeq: i + 1,
            title: ch.title,
            snippet: plain.slice(start, end),
          });
          if (fallbackHits.length >= limit) break;
        }
      }
      return {
        summary: `命中 ${fallbackHits.length} 章（关键词：${args.query}）`,
        hits: fallbackHits,
      };
    },
  });

  // 2. get_entity_state (read)
  registry.register({
    name: "get_entity_state",
    description: "按名称、别名或 ID 查询角色/地点/道具在目标章节之前的重放状态（生死、在场、属性与最近变更章号）。",
    permission: "read",
    source: "builtin",
    jsonSchema: {
      type: "object",
      properties: {
        entityNameOrId: { type: "string", description: "实体名称、别名或 ID" },
        upToChapterSeq: { type: "number", description: "截至章号（默认当前章）" },
      },
      required: ["entityNameOrId"],
    },
    inputSchema: z.object({
      entityNameOrId: z.string().trim().min(1).max(120),
      upToChapterSeq: z.number().int().min(1).optional(),
    }),
    execute: (args, ctx) => {
      const targetSeq = clampChapterSeq(args.upToChapterSeq ?? Math.max(1, ctx.currentChapterSeq), ctx.currentChapterSeq);
      const entityId = resolveEntityIdByNameOrId(ctx.novelId, args.entityNameOrId);
      // 作者可见性护栏：隐藏或尚未揭示的资料一律按「未找到/不可见」处理，绝不静默返回空对象。
      const repoRecord = findRepoEntityRecord(ctx.novelId, entityId, args.entityNameOrId);
      if (repoRecord && !isEntityVisibleAt(repoRecord, ctx.currentChapterSeq)) {
        return { summary: `未找到或当前章节不可见：${args.entityNameOrId}`, found: false };
      }
      if (entityId && hasBookMemoryDb(ctx.novelId)) {
        const db = getBookMemoryDb(ctx.novelId);
        const snapshot = replayWorldState(db, targetSeq);
        const stateObj = snapshot.entities[entityId];
        const metaRow = db
          .prepare("SELECT id, name, type, aliases_json FROM entities WHERE id = ? LIMIT 1")
          .get(entityId) as { id: string; name: string; type: string; aliases_json: string } | undefined;
        if (stateObj || metaRow) {
          let aliases: string[] = [];
          try { aliases = JSON.parse(metaRow?.aliases_json ?? "[]"); } catch {}
          return {
            summary: `${metaRow?.name ?? entityId}（截至第 ${targetSeq} 章）`,
            entityId,
            name: metaRow?.name ?? entityId,
            type: metaRow?.type ?? "character",
            aliases,
            state: stateObj ?? {},
          };
        }
      }
      const chars = repo.listCharacters(ctx.novelId).filter((ch) => isEntityVisibleAt(ch, ctx.currentChapterSeq));
      const c = chars.find(
        (ch) =>
          ch.id === args.entityNameOrId ||
          ch.name === args.entityNameOrId ||
          ch.aliases.includes(args.entityNameOrId),
      );
      if (c) {
        return {
          summary: `档案：${c.name}（${c.role}）`,
          entityId: c.id,
          name: c.name,
          type: "character",
          aliases: c.aliases,
          state: {
            identity: c.identity,
            personality: c.personality,
            currentState: c.currentState,
            goals: c.goals,
          },
        };
      }
      return { summary: `未找到或当前章节不可见：${args.entityNameOrId}`, found: false };
    },
  });

  // 3. get_character_knowledge (read)
  registry.register({
    name: "get_character_knowledge",
    description: "按 P4-3 半开区间 [since, until) 查询某角色截至目标章节已知、怀疑、被误导的事实及绝对盲区（blindSpots）。",
    permission: "read",
    source: "builtin",
    jsonSchema: {
      type: "object",
      properties: {
        characterNameOrId: { type: "string", description: "角色姓名、别名或 ID" },
        upToChapterSeq: { type: "number", description: "截至章号（默认当前章）" },
      },
      required: ["characterNameOrId"],
    },
    inputSchema: z.object({
      characterNameOrId: z.string().trim().min(1).max(120),
      upToChapterSeq: z.number().int().min(1).optional(),
    }),
    execute: (args, ctx) => {
      const targetSeq = clampChapterSeq(args.upToChapterSeq ?? Math.max(1, ctx.currentChapterSeq), ctx.currentChapterSeq);
      const entityId = resolveEntityIdByNameOrId(ctx.novelId, args.characterNameOrId);
      const repoRecord = findRepoEntityRecord(ctx.novelId, entityId, args.characterNameOrId);
      if (repoRecord && !isEntityVisibleAt(repoRecord, ctx.currentChapterSeq)) {
        return {
          summary: `未找到或当前章节不可见：${args.characterNameOrId}`,
          certain: [],
          suspected: [],
          misinformed: [],
          blindSpots: [],
        };
      }
      if (!entityId || !hasBookMemoryDb(ctx.novelId)) {
        return {
          summary: `未查到 ${args.characterNameOrId} 的认知记录`,
          certain: [],
          suspected: [],
          misinformed: [],
          blindSpots: [],
        };
      }
      const db = getBookMemoryDb(ctx.novelId);
      const epistemic = queryCharacterEpistemic(db, entityId, targetSeq);
      const certain = epistemic.knownFacts.filter((f) => f.confidence === "certain");
      const suspected = epistemic.knownFacts.filter((f) => f.confidence === "suspected");
      return {
        summary: `${args.characterNameOrId}：已知 ${certain.length} · 误信 ${epistemic.misinformedFacts.length} · 盲区 ${epistemic.blindSpots.length}`,
        characterId: entityId,
        upToChapterSeq: targetSeq,
        certain: certain.map((f) => ({ factId: f.id, summary: f.summary, sourceType: f.sourceType })),
        suspected: suspected.map((f) => ({ factId: f.id, summary: f.summary })),
        misinformed: epistemic.misinformedFacts.map((f) => ({
          factId: f.id,
          summary: f.summary,
          evidenceExcerpt: f.evidenceExcerpt ?? null,
        })),
        blindSpots: epistemic.blindSpots.map((f) => ({ factId: f.id, summary: f.summary })),
      };
    },
  });

  // 4. query_foreshadowing (read)
  registry.register({
    name: "query_foreshadowing",
    description: "查询全书未收束或全部伏笔列表（埋设章号、描述、状态与优先级）。",
    permission: "read",
    source: "builtin",
    jsonSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "all"], description: "筛选状态（默认 open）" },
        entityNameOrId: { type: "string", description: "可选按实体名过滤" },
      },
    },
    inputSchema: z.object({
      status: z.enum(["open", "all"]).optional(),
      entityNameOrId: z.string().trim().max(120).optional(),
    }),
    execute: (args, ctx) => {
      const onlyOpen = (args.status ?? "open") === "open";
      const results: Array<{
        id: string;
        title: string;
        description: string;
        state: string;
        plantedSeq?: number;
        priority?: string;
      }> = [];

      if (hasBookMemoryDb(ctx.novelId)) {
        const db = getBookMemoryDb(ctx.novelId);
        const hooks = queryRelevantHooks(db, Math.max(1, ctx.currentChapterSeq), []);
        for (const h of hooks) {
          if (onlyOpen && h.state !== "open" && h.state !== "triggered") continue;
          if (args.entityNameOrId && !`${h.title} ${h.description}`.includes(args.entityNameOrId)) continue;
          results.push({
            id: h.id,
            title: h.title,
            description: h.description,
            state: h.state,
            plantedSeq: h.expectedPayoffSeq ?? undefined,
            priority: h.priority,
          });
        }
      }

      if (results.length === 0) {
        const fsList = repo.listForeshadows(ctx.novelId);
        for (const f of fsList) {
          if (onlyOpen && (f.status === "paid" || f.status === "dropped")) continue;
          if (args.entityNameOrId && !`${f.title} ${f.description}`.includes(args.entityNameOrId)) continue;
          results.push({
            id: f.id,
            title: f.title,
            description: f.description,
            state: f.status,
          });
        }
      }

      return {
        summary: `查到 ${results.length} 条${onlyOpen ? "未回收" : ""}伏笔`,
        hooks: results.slice(0, 20),
      };
    },
  });

  // 5. query_conflicts (read)
  registry.register({
    name: "query_conflicts",
    description: "读取当前 conflict_queue 冲突队列（时间序倒置、认知重叠、重放前置条件违例、手工保护冲突）。",
    permission: "read",
    source: "builtin",
    jsonSchema: {
      type: "object",
      properties: {
        onlyOpen: { type: "boolean", description: "仅返回未裁决冲突（默认 true）" },
      },
    },
    inputSchema: z.object({
      onlyOpen: z.boolean().optional(),
    }),
    execute: (args, ctx) => {
      if (!hasBookMemoryDb(ctx.novelId)) {
        return { summary: "当前无未决冲突", conflicts: [] };
      }
      const db = getBookMemoryDb(ctx.novelId);
      const onlyOpen = args.onlyOpen !== false;
      const rows = listConflicts(db, { resolution: onlyOpen ? "open" : "all", limit: 20 });
      return {
        summary: `查到 ${rows.length} 条${onlyOpen ? "未决" : ""}冲突`,
        conflicts: rows.map((c) => ({
          id: c.id,
          type: c.conflictType,
          severity: c.severity,
          summary: c.summary,
          resolution: c.resolution,
        })),
      };
    },
  });

  // 6. read_chapter_slice (read)
  registry.register({
    name: "read_chapter_slice",
    description: "按章号分页补读指定远章正文片段（强制单次 <= 3000 字防爆上下文）。",
    permission: "read",
    source: "builtin",
    jsonSchema: {
      type: "object",
      properties: {
        chapterSeq: { type: "number", description: "章节序号（从 1 开始）" },
        paragraphStart: { type: "number", description: "起始段落索引（默认 0）" },
        maxChars: { type: "number", description: "最大字符数（默认 2000，上限 3000）" },
      },
      required: ["chapterSeq"],
    },
    inputSchema: z.object({
      chapterSeq: z.number().int().min(1),
      paragraphStart: z.number().int().min(0).optional(),
      maxChars: z.number().int().min(100).max(3000).optional(),
    }),
    execute: (args, ctx) => {
      const chapters = repo.listChapters(ctx.novelId);
      // 章号硬钳制：模型不能借 read_chapter_slice 读到作者当前写作位置之后的章节（防剧透）。
      const chapterSeq = clampChapterSeq(args.chapterSeq, ctx.currentChapterSeq);
      const ch = chapters[chapterSeq - 1];
      if (!ch) {
        return { summary: `第 ${chapterSeq} 章不存在`, found: false };
      }
      const plain = stripHtmlToPlainText(ch.content);
      const paragraphs = plain.split(/\n+/).filter((p) => p.trim().length > 0);
      const startIdx = Math.min(args.paragraphStart ?? 0, Math.max(0, paragraphs.length - 1));
      const maxChars = Math.min(3000, args.maxChars ?? 2000);
      let slice = "";
      let endIdx = startIdx;
      for (let i = startIdx; i < paragraphs.length; i += 1) {
        if (slice.length + paragraphs[i].length + 1 > maxChars && slice.length > 0) break;
        slice += (slice ? "\n" : "") + paragraphs[i];
        endIdx = i + 1;
      }
      return {
        summary: `第 ${chapterSeq} 章「${ch.title}」段落 ${startIdx}-${endIdx}/${paragraphs.length}`,
        chapterId: ch.id,
        chapterSeq,
        title: ch.title,
        totalParagraphs: paragraphs.length,
        hasMore: endIdx < paragraphs.length,
        text: slice.slice(0, 3000),
      };
    },
  });

  // 7. read_outline (read)
  registry.register({
    name: "read_outline",
    description: "读取作品总纲、卷纲、已归档的 10 章 arc 摘要与邻近章细纲。",
    permission: "read",
    source: "builtin",
    jsonSchema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["book", "volume", "arc", "chapter"], description: "大纲范围" },
        chapterSeq: { type: "number", description: "可选目标章号" },
      },
    },
    inputSchema: z.object({
      scope: z.enum(["book", "volume", "arc", "chapter"]).optional(),
      chapterSeq: z.number().int().min(1).optional(),
    }),
    execute: (args, ctx) => {
      const novel = repo.getNovel(ctx.novelId);
      const volumes = repo.listVolumes(ctx.novelId);
      const arcs: Array<{ startSeq: number; endSeq: number; content: string }> = [];
      if (hasBookMemoryDb(ctx.novelId)) {
        const db = getBookMemoryDb(ctx.novelId);
        const rows = db
          .prepare("SELECT start_seq, end_seq, content FROM summaries WHERE level = 'arc' ORDER BY start_seq ASC LIMIT 12")
          .all() as Array<{ start_seq: number; end_seq: number; content: string }>;
        for (const r of rows) {
          arcs.push({ startSeq: Number(r.start_seq), endSeq: Number(r.end_seq), content: String(r.content) });
        }
      }
      return {
        summary: `总纲 + ${volumes.length} 卷 + ${arcs.length} 条卷级摘要`,
        bookTitle: novel?.title ?? "",
        synopsis: novel?.synopsis?.slice(0, 1200) ?? "",
        volumes: volumes.map((v) => ({ id: v.id, title: v.title, summary: v.summary?.slice(0, 400) ?? "" })),
        arcs,
      };
    },
  });

  // 8. propose_outline_beat (propose)
  registry.register({
    name: "propose_outline_beat",
    description: "生成写前结构化场次节拍表（含参与者、冲突与禁泄密护栏），仅展示确认卡不写正文。",
    permission: "propose",
    source: "builtin",
    jsonSchema: {
      type: "object",
      properties: {
        beats: {
          type: "array",
          items: {
            type: "object",
            properties: {
              order: { type: "number" },
              goal: { type: "string" },
              participants: { type: "array", items: { type: "string" } },
              conflict: { type: "string" },
              epistemicGuardrails: { type: "array", items: { type: "string" } },
            },
            required: ["order", "goal", "conflict"],
          },
        },
        openHooksToTouch: { type: "array", items: { type: "string" } },
      },
      required: ["beats"],
    },
    inputSchema: z.object({
      beats: z
        .array(
          z.object({
            order: z.number().int().min(1),
            goal: z.string().min(1).max(300),
            participants: z.array(z.string().max(60)).default([]),
            conflict: z.string().min(1).max(300),
            epistemicGuardrails: z.array(z.string().max(200)).default([]),
          }),
        )
        .min(1)
        .max(10),
      openHooksToTouch: z.array(z.string().max(120)).default([]),
    }),
    execute: (args, ctx) => {
      const payload: BeatPlanPayload = {
        beats: args.beats,
        openHooksToTouch: args.openHooksToTouch,
      };
      ctx.onBeatPlan?.(payload);
      return {
        summary: `已生成 ${payload.beats.length} 步场次节拍提案`,
        accepted: true,
        beatPlan: payload,
      };
    },
  });

  // 9. propose_text_patch (propose)
  registry.register({
    name: "propose_text_patch",
    description:
      "提交带锚点定位的纯小说正文修订提案；后端先校验锚点有效性、正文净化（拦截 Markdown/工具字段/审校汇报渗入）及 chapter_locks 锁金句区间，绝不静默覆盖正文。",
    permission: "propose",
    source: "builtin",
    jsonSchema: {
      type: "object",
      properties: {
        paragraphIndex: { type: "number", description: "可选：原文章节中的 1-based 段落编号（对应正文标注的 [P1]、[P2]…），填写后可 100% 精准定位该段" },
        anchorQuote: { type: "string", description: "原文章节中被替换的精确锚点片段（纯正文原文，不要包含 [P1] 编号；patchOnly 模式严禁为空）" },
        replacementText: { type: "string", description: "建议替换后的纯小说正文（严禁夹杂 Markdown 标题/加粗/列表、内部字段名或跳过/核验结论等审校汇报）" },
        reason: { type: "string", description: "简短修改理由" },
      },
      required: ["anchorQuote", "replacementText", "reason"],
    },
    inputSchema: z.object({
      paragraphIndex: z.number().int().min(1).max(2000).optional(),
      anchorQuote: z.string().max(2000).optional().default(""),
      replacementText: z.string().min(1).max(8000),
      reason: z.string().min(1).max(300),
    }),
    execute: (args, ctx) => {
      const normalizedAnchor = args.anchorQuote.replace(/^\[P\d+\]\s*/i, "").trim();
      if (ctx.patchOnly && !normalizedAnchor) {
        throw new AgentToolError("PATCH_ANCHOR_REQUIRED", PATCH_ONLY_EMPTY_ANCHOR_ERROR);
      }
      if (!ctx.patchOnly && args.anchorQuote.length === 0) {
        throw new AgentToolError("INVALID_TOOL_ARGS", "anchorQuote 不能为空");
      }
      if (!args.replacementText.trim()) {
        throw new AgentToolError("PATCH_EMPTY_REPLACEMENT", "拒绝提交：replacementText 不能为空白。");
      }
      const purity = validatePatchProsePurity(args.replacementText);
      if (!purity.ok) {
        throw new AgentToolError(
          "PATCH_META_PROSE_REJECTED",
          purity.reason ?? "拒绝提交：replacementText 包含非小说正文内容，请改发到最终聊天回复中。",
        );
      }

      const conflictingLocks: Array<{ id: string; text: string }> = [];
      if (ctx.chapterId) {
        const locks = listChapterLockViews(ctx.chapterId);
        for (const lock of locks) {
          if (!lock.quote) continue;
          if (args.anchorQuote.includes(lock.quote) || lock.quote.includes(args.anchorQuote)) {
            conflictingLocks.push({ id: lock.id, text: lock.quote });
          }
        }
      }
      const proposal: TextPatchProposal = {
        chapterId: ctx.chapterId,
        ...(typeof args.paragraphIndex === "number" ? { paragraphIndex: args.paragraphIndex } : {}),
        anchorQuote: args.anchorQuote,
        replacementText: args.replacementText,
        reason: args.reason,
        lockConflict: conflictingLocks.length > 0,
        ...(conflictingLocks.length > 0 ? { conflictingLocks } : {}),
      };
      ctx.onTextPatch?.(proposal);
      return {
        summary: proposal.lockConflict
          ? `锁金句冲突（已阻断覆盖 ${conflictingLocks.length} 处）`
          : `已生成正文修订提案（等待作者审阅）`,
        proposal,
      };
    },
  });

  // 10. trace_entity_timeline (read) — A-3 跨章追踪实体状态迁移与道具/位置流转
  registry.register({
    name: "trace_entity_timeline",
    description:
      "按章序升序追踪指定实体（角色/道具/地点/势力）在所有已验证章节中的位置变化、持有物品得失、关系与状态迁移及原文证据。",
    permission: "read",
    source: "builtin",
    jsonSchema: {
      type: "object",
      properties: {
        entityNameOrId: { type: "string", description: "实体名称、别名或 ID" },
        fromChapterSeq: { type: "number", description: "起始章号（可选）" },
        toChapterSeq: { type: "number", description: "截止章号（可选）" },
        limit: { type: "number", description: "最多返回迁移事件条数（1-30，默认 15）" },
      },
      required: ["entityNameOrId"],
    },
    inputSchema: z.object({
      entityNameOrId: z.string().trim().min(1).max(120),
      fromChapterSeq: z.number().int().min(1).optional(),
      toChapterSeq: z.number().int().min(1).optional(),
      limit: z.number().int().min(1).max(30).optional(),
    }),
    execute: (args, ctx) => {
      const entityId = resolveEntityIdByNameOrId(ctx.novelId, args.entityNameOrId);
      if (!entityId || !hasBookMemoryDb(ctx.novelId)) {
        return {
          summary: `未在记忆库中找到实体「${args.entityNameOrId}」的时间线记录`,
          entityId,
          events: [],
        };
      }
      const db = getBookMemoryDb(ctx.novelId);
      const entRow = db
        .prepare("SELECT id, name, type FROM entities WHERE id = ? LIMIT 1")
        .get(entityId) as { id: string; name: string; type: string } | undefined;
      const fromSeq = args.fromChapterSeq ?? 1;
      // 截止章号硬钳制：模型不能借 toChapterSeq 看到作者当前写作位置之后的迁移（防剧透）。
      const toSeq = clampChapterSeq(args.toChapterSeq ?? 999999, ctx.currentChapterSeq);
      const limit = args.limit ?? 15;

      const rows = db
        .prepare(
          `SELECT cd.chapter_id, cd.seq_order, c.title AS chapter_title, cd.time_cursor_delta, cd.entity_ops_json
           FROM chapter_diffs cd
           LEFT JOIN chapters c ON c.id = cd.chapter_id
           WHERE cd.status = 'verified' AND cd.seq_order >= ? AND cd.seq_order <= ?
           ORDER BY cd.seq_order ASC, cd.diff_seq ASC`,
        )
        .all(fromSeq, toSeq) as Array<{
        chapter_id: string;
        seq_order: number;
        chapter_title: string | null;
        time_cursor_delta: string | null;
        entity_ops_json: string;
      }>;

      const events: Array<{
        chapterSeq: number;
        chapterId: string;
        chapterTitle: string;
        timeCursorDelta?: string;
        op: string;
        field: string;
        value: unknown;
        evidence?: string;
      }> = [];

      for (const r of rows) {
        let ops: Array<Record<string, unknown>> = [];
        try {
          ops = JSON.parse(r.entity_ops_json || "[]");
        } catch {
          ops = [];
        }
        for (const op of ops) {
          const targetId = String(op.entity_id ?? op.entityId ?? "");
          if (targetId !== entityId) continue;
          const field = String(op.field ?? op.path ?? op.op ?? "state");
          events.push({
            chapterSeq: Number(r.seq_order),
            chapterId: r.chapter_id,
            chapterTitle: r.chapter_title || `第${r.seq_order}章`,
            ...(r.time_cursor_delta ? { timeCursorDelta: r.time_cursor_delta } : {}),
            op: String(op.op ?? "set"),
            field,
            value: op.value ?? op.new_value ?? op.delta ?? null,
            ...(typeof op.evidence === "string" && op.evidence.trim()
              ? { evidence: op.evidence.trim().slice(0, 140) }
              : typeof op.evidence_excerpt === "string" && op.evidence_excerpt.trim()
                ? { evidence: op.evidence_excerpt.trim().slice(0, 140) }
                : {}),
          });
          if (events.length >= limit) break;
        }
        if (events.length >= limit) break;
      }

      return {
        summary: `追踪「${entRow?.name ?? entityId}」第 ${fromSeq}–${toSeq === 999999 ? "末" : toSeq} 章共 ${events.length} 条状态迁移`,
        entityId,
        entityName: entRow?.name ?? args.entityNameOrId,
        entityType: entRow?.type ?? "unknown",
        events,
      };
    },
  });

  // 11. check_voice_samples (read) — A-3 抽取角色真实对白样本锚定人物腔调
  registry.register({
    name: "check_voice_samples",
    description:
      "从已验证章节中抽取指定角色（含别名）的典型对白与说话方式样本（优先中文引号对白）及出处章号，供续写与口吻精修锚定真实人物腔调。",
    permission: "read",
    source: "builtin",
    jsonSchema: {
      type: "object",
      properties: {
        characterNameOrId: { type: "string", description: "角色名称、别名或 ID" },
        limit: { type: "number", description: "最多返回对白样本数（1-8，默认 5）" },
      },
      required: ["characterNameOrId"],
    },
    inputSchema: z.object({
      characterNameOrId: z.string().trim().min(1).max(120),
      limit: z.number().int().min(1).max(8).optional(),
    }),
    execute: (args, ctx) => {
      const limit = args.limit ?? 5;
      const entityId = resolveEntityIdByNameOrId(ctx.novelId, args.characterNameOrId);
      const names = new Set<string>([args.characterNameOrId.trim()]);

      if (entityId && hasBookMemoryDb(ctx.novelId)) {
        const db = getBookMemoryDb(ctx.novelId);
        const ent = db.prepare("SELECT name, aliases_json FROM entities WHERE id = ? LIMIT 1").get(entityId) as
          | { name: string; aliases_json: string }
          | undefined;
        if (ent?.name) names.add(ent.name.trim());
        if (ent?.aliases_json) {
          try {
            for (const a of JSON.parse(ent.aliases_json) as string[]) {
              if (typeof a === "string" && a.trim().length >= 2) names.add(a.trim());
            }
          } catch {
            /* ignore */
          }
        }
        for (const a of listEntityAliases(ctx.novelId)) {
          if (a.entityId === entityId && a.aliasText.trim().length >= 2) {
            names.add(a.aliasText.trim());
          }
        }
      }

      const nameList = [...names].filter((n) => n.length >= 2);
      const samples: Array<{ chapterSeq: number; chapterTitle: string; matchedName: string; excerpt: string }> = [];

      const collectFromText = (seq: number, title: string, plainText: string) => {
        const paragraphs = plainText.split(/\n+/).map((p) => p.trim()).filter(Boolean);
        for (const para of paragraphs) {
          if (samples.length >= limit) return;
          const hitName = nameList.find((n) => para.includes(n));
          if (!hitName) continue;
          const hasQuote = /[“「『][^”」』]{2,}[”」』]/.test(para);
          if (!hasQuote) continue;
          samples.push({
            chapterSeq: seq,
            chapterTitle: title,
            matchedName: hitName,
            excerpt: para.slice(0, 220),
          });
        }
      };

      if (hasBookMemoryDb(ctx.novelId)) {
        const db = getBookMemoryDb(ctx.novelId);
        const maxSeq = maxReadableSeq(ctx.currentChapterSeq);
        const rows = db
          .prepare(
            `SELECT cc.seq_order, cc.title, cc.body_text
             FROM chapter_contents cc
             LEFT JOIN chapters c ON c.id = cc.chapter_id
             WHERE (c.state = 'verified' OR c.state IS NULL) AND cc.seq_order <= ?
             ORDER BY cc.seq_order DESC
             LIMIT 40`,
          )
          .all(maxSeq) as Array<{ seq_order: number; title: string; body_text: string }>;
        for (const r of rows) {
          collectFromText(Number(r.seq_order), r.title || `第${r.seq_order}章`, r.body_text || "");
          if (samples.length >= limit) break;
        }
      }

      if (samples.length < limit) {
        const chapters = repo.listChapters(ctx.novelId);
        const maxSeq = maxReadableSeq(ctx.currentChapterSeq);
        for (let i = chapters.length - 1; i >= 0 && samples.length < limit; i -= 1) {
          // 倒序扫描范围同样不得越过当前章（防剧透）
          if (i + 1 > maxSeq) continue;
          const ch = chapters[i];
          const already = samples.some((s) => s.chapterSeq === i + 1);
          if (already) continue;
          collectFromText(i + 1, ch.title, stripHtmlToPlainText(ch.content));
        }
      }

      return {
        summary: `抽取「${args.characterNameOrId}」对白样本 ${samples.length} 条`,
        characterName: args.characterNameOrId,
        matchedAliases: nameList,
        samples,
      };
    },
  });

  // 12. verify_timeline_sequence (read) — A-3 时间线/逾期伏笔/半开认知区间体检
  registry.register({
    name: "verify_timeline_sequence",
    description:
      "确定性扫描章节时间游标、已超过预期回收章号仍为 open 的逾期伏笔、knowledge_edges 半开区间异常以及未决冲突统计。",
    permission: "read",
    source: "builtin",
    jsonSchema: {
      type: "object",
      properties: {
        upToChapterSeq: { type: "number", description: "扫描截止章号（默认当前章）" },
      },
    },
    inputSchema: z.object({
      upToChapterSeq: z.number().int().min(1).optional(),
    }),
    execute: (args, ctx) => {
      // 扫描截止章号同样硬钳制：不允许模型借 upToChapterSeq 扫到作者尚未写到的章节。
      const upToSeq = clampChapterSeq(args.upToChapterSeq ?? Math.max(1, ctx.currentChapterSeq), ctx.currentChapterSeq);
      if (!hasBookMemoryDb(ctx.novelId)) {
        return {
          summary: `第 ${upToSeq} 章前尚未初始化记忆库，暂无时间线异常`,
          upToChapterSeq: upToSeq,
          timeCursors: [],
          overdueHooks: [],
          invalidKnowledgeIntervals: [],
          openConflictsCount: 0,
        };
      }
      const db = getBookMemoryDb(ctx.novelId);
      const timeCursors = db
        .prepare(
          `SELECT cd.seq_order, c.title, cd.time_cursor_delta
           FROM chapter_diffs cd
           LEFT JOIN chapters c ON c.id = cd.chapter_id
           WHERE cd.status = 'verified' AND cd.seq_order <= ? AND cd.time_cursor_delta IS NOT NULL AND TRIM(cd.time_cursor_delta) != ''
           ORDER BY cd.seq_order ASC
           LIMIT 30`,
        )
        .all(upToSeq) as Array<{ seq_order: number; title: string | null; time_cursor_delta: string }>;

      const overdueHooks = db
        .prepare(
          `SELECT id, title, planted_seq_order, expected_payoff_seq, priority
           FROM hooks
           WHERE state = 'open' AND expected_payoff_seq IS NOT NULL AND expected_payoff_seq <= ?
           ORDER BY expected_payoff_seq ASC
           LIMIT 20`,
        )
        .all(upToSeq) as Array<{
        id: string;
        title: string;
        planted_seq_order: number;
        expected_payoff_seq: number;
        priority: string;
      }>;

      const invalidKnowledgeIntervals = db
        .prepare(
          `SELECT id, character_id, fact_id, seq_order, until_seq_order
           FROM knowledge_edges
           WHERE until_seq_order IS NOT NULL AND until_seq_order <= seq_order
           LIMIT 20`,
        )
        .all() as Array<{
        id: string;
        character_id: string;
        fact_id: string;
        seq_order: number;
        until_seq_order: number;
      }>;

      const openConflicts = listConflicts(db, { resolution: "open", limit: 30 });

      return {
        summary: `截至第 ${upToSeq} 章：逾期伏笔 ${overdueHooks.length} 条、认知区间异常 ${invalidKnowledgeIntervals.length} 条、未决冲突 ${openConflicts.length} 条`,
        upToChapterSeq: upToSeq,
        timeCursors: timeCursors.map((t) => ({
          chapterSeq: Number(t.seq_order),
          title: t.title || `第${t.seq_order}章`,
          timeCursorDelta: t.time_cursor_delta,
        })),
        overdueHooks: overdueHooks.map((h) => ({
          id: h.id,
          title: h.title,
          plantedSeq: Number(h.planted_seq_order),
          expectedPayoffSeq: Number(h.expected_payoff_seq),
          priority: h.priority,
        })),
        invalidKnowledgeIntervals: invalidKnowledgeIntervals.map((k) => ({
          id: k.id,
          characterId: k.character_id,
          factId: k.fact_id,
          sinceSeq: Number(k.seq_order),
          untilSeq: Number(k.until_seq_order),
        })),
        openConflictsCount: openConflicts.length,
      };
    },
  });

  // 13. propose_memory_patch (propose) — A-3 仅产出记忆补丁预览提案，严禁直写 memory.db
  registry.register({
    name: "propose_memory_patch",
    description:
      "提交结构化记忆库补丁建议（新增别名/新增伏笔/标记秘密事实/更正笔记），仅产出前端预览提案卡等待作者确认，绝不直接写入 memory.db。",
    permission: "propose",
    source: "builtin",
    jsonSchema: {
      type: "object",
      properties: {
        patchType: {
          type: "string",
          enum: ["add_alias", "add_hook", "flag_secret_fact", "note_correction"],
          description: "记忆补丁类型",
        },
        payload: { type: "object", description: "补丁负载字段" },
        reason: { type: "string", description: "建议理由" },
      },
      required: ["patchType", "payload", "reason"],
    },
    inputSchema: z.object({
      patchType: z.enum(["add_alias", "add_hook", "flag_secret_fact", "note_correction"]),
      payload: z.record(z.string(), z.unknown()),
      reason: z.string().trim().min(1).max(300),
    }),
    execute: (args, ctx) => {
      const proposal: MemoryPatchProposal = {
        id: `mp_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
        patchType: args.patchType,
        payload: args.payload,
        reason: args.reason,
      };
      ctx.onMemoryPatch?.(proposal);
      return {
        summary: `已生成记忆补丁提案（${args.patchType}，待作者手动确认，未直接写入记忆库）`,
        proposal,
      };
    },
  });

  // 14. query_meme_diagnostics (read) — 梗库只读审阅诊断（严格受 settings.memes.enabled 门控，零写权限）
  registry.register({
    name: "query_meme_diagnostics",
    description:
      "只读扫描当前章正文与梗库：角色越界用词（命中 forbiddenFactions）、百科全书式生硬下定义注释、T3/T4 现代词皮出戏、非 T0 无阶段推进的机械复读，并提示高契合度已埋土著梗的回调机会。只产出诊断条目，绝不修改正文。",
    permission: "read",
    source: "builtin",
    jsonSchema: {
      type: "object",
      properties: {
        chapterId: { type: "string", description: "待诊断章节 id（默认当前章）" },
        seriousRegister: { type: "boolean", description: "作品是否偏严肃/历史语域（提升出戏预警等级）" },
      },
    },
    inputSchema: z.object({
      chapterId: z.string().optional(),
      seriousRegister: z.boolean().optional(),
    }),
    execute: (args, ctx) => {
      // 门控：梗库关闭时零检索、零诊断，直接返回
      if (!repo.getSettings().memes.enabled) {
        return { summary: "梗库模块已关闭，跳过梗库诊断（零检索、零注入）", enabled: false, diagnostics: [] };
      }
      const chapterId = args.chapterId ?? ctx.chapterId;
      if (!chapterId) {
        return { summary: "未指定章节，无法执行梗库诊断", enabled: true, diagnostics: [] };
      }
      const chapter = repo.getChapter(chapterId);
      if (!chapter || chapter.novelId !== ctx.novelId) {
        return { summary: "章节不存在或不属于该作品，无法执行梗库诊断", enabled: true, diagnostics: [] };
      }
      const chapterText = stripHtmlToPlainText(chapter.content ?? "");
      const memes = memeRepo.listMemes({ novelId: ctx.novelId });
      const diagnostics = evaluateMemeReviewDiagnostics({
        memes,
        occurrencesByMemeId: memeRepo.listMemeOccurrencesByNovel(ctx.novelId),
        chapterText,
        currentChapterNum: memeRepo.getMemeChapterNumber(ctx.novelId, chapterId),
        factionTags: collectChapterFactionTags(ctx.novelId, chapterId),
        seriousRegister: args.seriousRegister,
      });
      const count = (severity: "high" | "medium" | "low") => diagnostics.filter((item) => item.severity === severity).length;
      return {
        summary: `梗库诊断 ${diagnostics.length} 条（高 ${count("high")} / 中 ${count("medium")} / 低 ${count("low")}）`,
        enabled: true,
        chapterId,
        checkedMemes: memes.length,
        diagnostics,
      };
    },
  });
}
