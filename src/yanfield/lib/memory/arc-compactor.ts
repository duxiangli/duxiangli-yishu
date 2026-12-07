/**
 * P3-1 每 10 章 Arc 单元归档汇总、无表迁移源指纹守卫（sourceFingerprint）与人工审阅入账服务层
 *
 * 工程红线：
 * 1. 零静默覆盖：proposeArcCompaction 绝不写入 summaries 或 ledger/summaries.json；
 * 2. 仅 confirmArcCompaction 在单 memoryTx 内二次核验实时 sourceFingerprint 后入账并刷盘；
 * 3. 10 章固定对齐（1–10、11–20、21–30…），非 10 章边界直接返回 422 INVALID_ARC_RANGE。
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { resolveTarget } from "@/lib/ai/engine";
import { streamCompletion, type AiMessage } from "@/lib/ai/provider";
import { completeUnifiedJson, resolveProfileForRole } from "@/lib/ai/providers/router";
import { stripThinkTags } from "@/lib/ai/providers/security";
import type { MemoryChapterState, MemorySummaryStatus } from "@/lib/types";
import { estimateTokens, uid } from "@/lib/ui/cn";
import { getBookMemoryDb, memoryTx } from "./db";
import { flushBookLedgerFromDb } from "./disk-writer";
import { isMemoryNovelExists, MemoryApiError } from "./extractor";
import { replayWorldState } from "./replay";
import {
  formatArcSummaryContent,
  parseArcSummaryProposal,
  type ArcSummaryProposal,
} from "./schema";

export type ArcUnitStatus = "incomplete" | "ready" | "verified" | "stale";

export interface ArcBlockingChapter {
  seqOrder: number;
  chapterId: string | null;
  title: string | null;
  state: MemoryChapterState | "missing" | "missing_summary";
}

export interface ArcCompactionUnit {
  startSeq: number;
  endSeq: number;
  status: ArcUnitStatus;
  verifiedChapterCount: number;
  totalChapters: number;
  blockingChapters: ArcBlockingChapter[];
  sourceFingerprint: string | null;
  existingSummary: {
    id: string;
    content: string;
    status: MemorySummaryStatus;
    updatedAt: string;
  } | null;
}

export interface ProposeArcCompactionResult {
  startSeq: number;
  endSeq: number;
  sourceFingerprint: string;
  previousSummaryContent: string | null;
  proposal: ArcSummaryProposal;
}

export interface ConfirmArcCompactionResult {
  status: "verified";
  summaryId: string;
  startSeq: number;
  endSeq: number;
  content: string;
  sourceFingerprint: string;
}

export function assertValidArcRange(startSeq: number, endSeq: number): void {
  const valid =
    Number.isInteger(startSeq) &&
    Number.isInteger(endSeq) &&
    startSeq >= 1 &&
    (startSeq - 1) % 10 === 0 &&
    endSeq === startSeq + 9;
  if (!valid) {
    throw new MemoryApiError(
      422,
      "INVALID_ARC_RANGE",
      `Arc 归档区间必须按 10 章固定对齐（如 1–10、11–20），收到 ${startSeq}–${endSeq}`,
      { startSeq, endSeq },
    );
  }
}

interface RangeChapterInfo {
  id: string;
  seqOrder: number;
  title: string;
  contentHash: string;
  state: MemoryChapterState;
  latestVerifiedDiffId: string | null;
  chapterSummary: string | null;
}

function inspectArcRange(
  db: DatabaseSync,
  startSeq: number,
  endSeq: number,
): {
  chapters: RangeChapterInfo[];
  blockingChapters: ArcBlockingChapter[];
  verifiedChapterCount: number;
  existingSummary: ArcCompactionUnit["existingSummary"];
} {
  const chapterRows = db
    .prepare(
      `SELECT c.id, c.seq_order, c.title, c.content_hash, c.state,
              (SELECT d.id FROM chapter_diffs d
               WHERE d.chapter_id = c.id AND d.status = 'verified'
               ORDER BY d.diff_version DESC LIMIT 1) AS latest_verified_diff_id,
              (SELECT s.content FROM summaries s
               WHERE s.chapter_id = c.id AND s.level = 'chapter' AND s.status = 'verified'
               ORDER BY s.updated_at DESC LIMIT 1) AS chapter_summary
       FROM chapters c
       WHERE c.seq_order BETWEEN ? AND ?
       ORDER BY c.seq_order ASC`,
    )
    .all(startSeq, endSeq) as Array<{
    id: string;
    seq_order: number;
    title: string;
    content_hash: string;
    state: MemoryChapterState;
    latest_verified_diff_id: string | null;
    chapter_summary: string | null;
  }>;

  const bySeq = new Map<number, RangeChapterInfo>();
  for (const r of chapterRows) {
    bySeq.set(Number(r.seq_order), {
      id: r.id,
      seqOrder: Number(r.seq_order),
      title: r.title,
      contentHash: r.content_hash,
      state: r.state,
      latestVerifiedDiffId: r.latest_verified_diff_id ?? null,
      chapterSummary: r.chapter_summary?.trim() || null,
    });
  }

  const chapters: RangeChapterInfo[] = [];
  const blockingChapters: ArcBlockingChapter[] = [];
  let verifiedChapterCount = 0;

  for (let seq = startSeq; seq <= endSeq; seq += 1) {
    const item = bySeq.get(seq);
    if (!item) {
      blockingChapters.push({ seqOrder: seq, chapterId: null, title: null, state: "missing" });
      continue;
    }
    chapters.push(item);
    if (item.state !== "verified") {
      blockingChapters.push({ seqOrder: seq, chapterId: item.id, title: item.title, state: item.state });
      continue;
    }
    if (!item.chapterSummary) {
      blockingChapters.push({ seqOrder: seq, chapterId: item.id, title: item.title, state: "missing_summary" });
      continue;
    }
    verifiedChapterCount += 1;
  }

  const summaryRow = db
    .prepare(
      `SELECT id, content, status, updated_at
       FROM summaries
       WHERE level = 'arc' AND start_seq = ? AND end_seq = ?
       ORDER BY updated_at DESC LIMIT 1`,
    )
    .get(startSeq, endSeq) as
    | { id: string; content: string; status: MemorySummaryStatus; updated_at: string }
    | undefined;

  const existingSummary = summaryRow
    ? {
        id: summaryRow.id,
        content: summaryRow.content,
        status: summaryRow.status,
        updatedAt: summaryRow.updated_at,
      }
    : null;

  return { chapters, blockingChapters, verifiedChapterCount, existingSummary };
}

/**
 * 无表迁移源指纹守卫：
 * 按 seq_order ASC 拼接区间 10 章的 chapterId|seqOrder|contentHash|latestVerifiedDiffId|chapterSummaryContent
 * 以及区间内新建/关闭的 hooks (id|state|closed_seq_order)，求取确定性 SHA-256。
 */
export function computeArcSourceFingerprint(
  db: DatabaseSync,
  startSeq: number,
  endSeq: number,
): string {
  const { chapters } = inspectArcRange(db, startSeq, endSeq);
  const parts: string[] = [`range:${startSeq}-${endSeq}`];

  for (const ch of chapters) {
    parts.push(
      `ch:${ch.id}|${ch.seqOrder}|${ch.contentHash}|${ch.latestVerifiedDiffId ?? ""}|${ch.chapterSummary ?? ""}`,
    );
  }

  const hooks = db
    .prepare(
      `SELECT id, state, closed_seq_order
       FROM hooks
       WHERE (planted_seq_order BETWEEN ? AND ?)
          OR (closed_seq_order BETWEEN ? AND ?)
       ORDER BY id ASC`,
    )
    .all(startSeq, endSeq, startSeq, endSeq) as Array<{
    id: string;
    state: string;
    closed_seq_order: number | null;
  }>;

  for (const h of hooks) {
    parts.push(`hook:${h.id}|${h.state}|${h.closed_seq_order ?? ""}`);
  }

  return createHash("sha256").update(parts.join("\n"), "utf8").digest("hex");
}

/**
 * 列出全书所有 10 章 Arc 单元及其状态（incomplete / ready / verified / stale）。
 */
export function listArcCompactionUnits(novelId: string): {
  novelId: string;
  units: ArcCompactionUnit[];
} {
  if (!isMemoryNovelExists(novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const db = getBookMemoryDb(novelId);
  const maxChapRow = db
    .prepare("SELECT COALESCE(MAX(seq_order), 0) AS m FROM chapters")
    .get() as { m: number };
  const maxArcRow = db
    .prepare("SELECT COALESCE(MAX(end_seq), 0) AS m FROM summaries WHERE level = 'arc'")
    .get() as { m: number };

  const highestSeq = Math.max(Number(maxChapRow.m), Number(maxArcRow.m));
  if (highestSeq < 1) return { novelId, units: [] };

  const totalUnits = Math.ceil(highestSeq / 10);
  const units: ArcCompactionUnit[] = [];

  for (let i = 0; i < totalUnits; i += 1) {
    const startSeq = i * 10 + 1;
    const endSeq = startSeq + 9;
    const { chapters, blockingChapters, verifiedChapterCount, existingSummary } = inspectArcRange(
      db,
      startSeq,
      endSeq,
    );

    let status: ArcUnitStatus;
    if (blockingChapters.length > 0) {
      status = existingSummary?.status === "stale" ? "stale" : "incomplete";
    } else if (!existingSummary) {
      status = "ready";
    } else if (existingSummary.status === "verified") {
      status = "verified";
    } else {
      status = "stale";
    }

    const sourceFingerprint =
      blockingChapters.length === 0 ? computeArcSourceFingerprint(db, startSeq, endSeq) : null;

    units.push({
      startSeq,
      endSeq,
      status,
      verifiedChapterCount,
      totalChapters: chapters.length,
      blockingChapters,
      sourceFingerprint,
      existingSummary,
    });
  }

  return { novelId, units };
}

function buildArcPromptMessages(
  db: DatabaseSync,
  startSeq: number,
  endSeq: number,
  chapters: RangeChapterInfo[],
  previousSummaryContent: string | null,
): AiMessage[] {
  const beforeState = replayWorldState(db, startSeq);
  const afterState = replayWorldState(db, endSeq + 1);

  const entityNames = new Map(
    (db.prepare("SELECT id, name FROM entities").all() as Array<{ id: string; name: string }>).map((e) => [
      e.id,
      e.name,
    ]),
  );

  // 提炼区间净物理状态变化
  const netStateChanges: string[] = [];
  const allEntityIds = new Set([...Object.keys(beforeState.entities), ...Object.keys(afterState.entities)]);
  for (const eid of allEntityIds) {
    const b = beforeState.entities[eid] ?? {};
    const a = afterState.entities[eid] ?? {};
    const bJson = JSON.stringify(b);
    const aJson = JSON.stringify(a);
    if (bJson !== aJson) {
      netStateChanges.push(`- ${entityNames.get(eid) ?? eid}：${bJson} -> ${aJson}`);
    }
  }

  // 本单元新增事实与认知边
  const facts = db
    .prepare(
      `SELECT id, summary, is_secret, origin_seq_order
       FROM facts
       WHERE status = 'active' AND origin_seq_order BETWEEN ? AND ?
       ORDER BY origin_seq_order ASC`,
    )
    .all(startSeq, endSeq) as Array<{
    id: string;
    summary: string;
    is_secret: number;
    origin_seq_order: number;
  }>;

  const edges = db
    .prepare(
      `SELECT ke.character_id, ke.fact_id, ke.confidence, ke.seq_order, f.summary
       FROM knowledge_edges ke
       JOIN facts f ON f.id = ke.fact_id
       WHERE ke.status = 'verified' AND ke.seq_order BETWEEN ? AND ?
       ORDER BY ke.seq_order ASC`,
    )
    .all(startSeq, endSeq) as Array<{
    character_id: string;
    fact_id: string;
    confidence: string;
    seq_order: number;
    summary: string;
  }>;

  // 本单元伏笔流转
  const hooks = db
    .prepare(
      `SELECT id, title, description, state, planted_seq_order, closed_seq_order
       FROM hooks
       WHERE (planted_seq_order BETWEEN ? AND ?)
          OR (closed_seq_order BETWEEN ? AND ?)
          OR state IN ('open', 'triggered')
       ORDER BY planted_seq_order ASC`,
    )
    .all(startSeq, endSeq, startSeq, endSeq) as Array<{
    id: string;
    title: string;
    description: string;
    state: string;
    planted_seq_order: number;
    closed_seq_order: number | null;
  }>;

  const system = [
    "<ROLE>",
    `你是长篇小说确定性记忆引擎的“10 章单元归档压缩器（Arc Compactor）”。`,
    `你的唯一职责是：将第 ${startSeq} 至第 ${endSeq} 章的 10 份已核验章纲、物理净变化与伏笔流转，压缩为一份高密度、纯客观事实的单元归档摘要，供后续章节作为 L3 长期历史锚点调用。`,
    "</ROLE>",
    "",
    "<HARD_RULES>",
    "1. 【纯事实客观编年】严格忠实于输入的 10 份已核验章纲，按因果推进概括本单元主线起承转合、关键冲突与结局定局；严禁脑补未发生事件，严禁写文学评论或空泛形容。",
    "2. 【篇幅克制】`summary_text` 控制在 350–600 汉字，信息密度高、不遗漏关键人物去向与重大秘密转折。",
    "3. 【保留未收伏笔】所有在区间末尾仍处于 open/triggered 状态的重大伏笔，必须在 `carry_over_hooks` 中明确保留，防止长篇遗忘暗线。",
    "4. 【严格区分隐秘真相】提及 `is_secret=true` 的隐秘事实时，如实写清“谁知晓、谁被误导、谁仍不知情”，不得笼统写成众人皆知。",
    "5. 【严格 JSON 输出】只输出单个合法 JSON 对象，禁止附带任何额外解释文本。",
    "</HARD_RULES>",
  ].join("\n");

  const userLines = [
    `请压缩汇总第 ${startSeq} 至第 ${endSeq} 章，并严格输出 JSON：`,
    '{ "arc_title": string (2-32字), "summary_text": string (120-900字，建议350-600字), "key_turning_points": string[] (2-6条), "carry_over_hooks": string[] }',
    "",
    "### 1. 本单元 10 章已核验细纲",
    ...chapters.map((c) => `- 第 ${c.seqOrder} 章《${c.title}》：${c.chapterSummary}`),
    "",
    "### 2. 本单元物理状态净变化",
    ...(netStateChanges.length > 0 ? netStateChanges : ["（无显著物理状态变更）"]),
    "",
    "### 3. 本单元关键事实与角色认知转折",
    ...(facts.length > 0
      ? facts.map((f) => `- [第${f.origin_seq_order}章｜${f.is_secret ? "隐秘事实" : "公开事实"}] ${f.summary}`)
      : ["（无新增活跃事实）"]),
    ...(edges.length > 0
      ? edges.map(
          (e) =>
            `  · 认知边：${entityNames.get(e.character_id) ?? e.character_id} [${e.confidence}] -> ${e.summary}（第${e.seq_order}章）`,
        )
      : []),
    "",
    "### 4. 伏笔流转（新埋 / 触发 / 已收 / 仍未收）",
    ...(hooks.length > 0
      ? hooks.map(
          (h) =>
            `- [${h.state}] ${h.title}：${h.description}（埋于第${h.planted_seq_order}章${h.closed_seq_order ? `，收于第${h.closed_seq_order}章` : ""}）`,
        )
      : ["（无关联伏笔）"]),
  ];

  if (previousSummaryContent) {
    userLines.push(
      "",
      "### 5. 上一版已归档摘要（仅供参考，一切以最新 10 章细纲为准）",
      previousSummaryContent,
    );
  }

  return [
    { role: "system", content: system },
    { role: "user", content: userLines.join("\n") },
  ];
}

function stripJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced?.[1]) return fenced[1].trim();
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first >= 0 && last > first) return trimmed.slice(first, last + 1);
  return trimmed;
}

function buildDemoArcProposal(
  db: DatabaseSync,
  startSeq: number,
  endSeq: number,
  chapters: RangeChapterInfo[],
): ArcSummaryProposal {
  const openHooks = db
    .prepare("SELECT title FROM hooks WHERE state IN ('open', 'triggered') ORDER BY planted_seq_order ASC LIMIT 6")
    .all() as Array<{ title: string }>;

  const parts = chapters.map((c) => `第${c.seqOrder}章《${c.title}》：${(c.chapterSummary ?? "").slice(0, 48)}`);
  let summaryText = `本单元覆盖第${startSeq}至第${endSeq}章主线推进。${parts.join("；")}。`;
  while (summaryText.length < 130) {
    summaryText += ` 期间各主要人物按时间线依次推进局势，核心线索与伏笔延续至后续章节。`;
  }
  summaryText = summaryText.slice(0, 620);

  const first = chapters[0];
  const mid = chapters[Math.floor(chapters.length / 2)];
  const last = chapters[chapters.length - 1];
  const keyTurningPoints = [
    `第${first.seqOrder}章《${first.title}》开启本单元主线`,
    `第${mid.seqOrder}章《${mid.title}》局势转折与线索推进`,
    `第${last.seqOrder}章《${last.title}》收束本单元阶段冲突`,
  ];

  return parseArcSummaryProposal({
    arc_title: `第${startSeq}至${endSeq}章卷宗`,
    summary_text: summaryText,
    key_turning_points: keyTurningPoints,
    carry_over_hooks: openHooks.map((h) => h.title),
  });
}

/**
 * 生成指定 10 章区间的待审阅 Arc 提案（严禁写入 summaries 或 ledger/summaries.json）。
 */
export async function proposeArcCompaction(input: {
  novelId: string;
  startSeq: number;
  endSeq: number;
  signal?: AbortSignal;
}): Promise<ProposeArcCompactionResult> {
  if (!isMemoryNovelExists(input.novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${input.novelId} 不存在`);
  }
  assertValidArcRange(input.startSeq, input.endSeq);

  const db = getBookMemoryDb(input.novelId);
  const { chapters, blockingChapters, existingSummary } = inspectArcRange(db, input.startSeq, input.endSeq);
  if (blockingChapters.length > 0) {
    throw new MemoryApiError(
      409,
      "ARC_UNIT_INCOMPLETE",
      `第 ${input.startSeq}–${input.endSeq} 章尚未全部核验完成，无法生成归档提案`,
      { blockingChapters },
    );
  }

  const sourceFingerprint = computeArcSourceFingerprint(db, input.startSeq, input.endSeq);
  const previousSummaryContent = existingSummary?.content ?? null;

  const routedArc = resolveProfileForRole("utility");
  let proposal: ArcSummaryProposal | null = null;
  if (routedArc) {
    const messages = buildArcPromptMessages(db, input.startSeq, input.endSeq, chapters, previousSummaryContent);
    const sysMsg = messages.find((m) => m.role === "system")?.content ?? "";
    const userMsg = messages.find((m) => m.role === "user")?.content ?? "";
    let lastRaw = "";
    let lastErr = "";

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const attemptMsgs: Array<{ role: "user" | "assistant"; content: string }> =
        attempt === 0
          ? [{ role: "user", content: userMsg }]
          : [
              { role: "user", content: userMsg },
              { role: "assistant", content: lastRaw || "{}" },
              {
                role: "user",
                content: `你刚才输出的 JSON 未通过 Schema 校验（${lastErr}）。请严格输出单个合法 JSON 对象，字段名与长度约束必须完全符合要求。`,
              },
            ];

      const jsonRes = await completeUnifiedJson("utility", {
        systemStaticPrefix: sysMsg,
        messages: attemptMsgs,
        temperature: 0.1,
        maxOutputTokens: 1600,
        responseFormat: { type: "json_object" },
        signal: input.signal,
      }, routedArc.profile.id);
      lastRaw = stripThinkTags(jsonRes.text);
      try {
        const json = JSON.parse(stripJsonFence(lastRaw)) as unknown;
        proposal = parseArcSummaryProposal(json);
        break;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    if (!proposal) {
      throw new MemoryApiError(
        422,
        "ARC_PROPOSAL_VALIDATION_FAILED",
        `Arc 归档提案连续两次未通过 JSON/Zod 校验：${lastErr}`,
        { rawOutput: lastRaw.slice(0, 1200) },
      );
    }
  } else {
    let target: ReturnType<typeof resolveTarget>;
    try {
      target = resolveTarget("chat");
    } catch {
      const nowIso = new Date().toISOString();
      target = {
        provider: {
          id: "demo",
          name: "离线演示模式",
          kind: "demo",
          baseUrl: "",
          apiKey: "",
          models: [{ id: "yanfield-demo", label: "离线演示模型", contextWindow: 32000 }],
          enabled: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        model: "yanfield-demo",
        role: "chat",
      };
    }

    if (target.provider.kind === "demo") {
      proposal = buildDemoArcProposal(db, input.startSeq, input.endSeq, chapters);
    } else {
      const messages = buildArcPromptMessages(db, input.startSeq, input.endSeq, chapters, previousSummaryContent);
      let lastRaw = "";
      let lastErr = "";

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const attemptMessages: AiMessage[] =
          attempt === 0
            ? messages
            : [
                ...messages,
                { role: "assistant", content: lastRaw || "{}" },
                {
                  role: "user",
                  content: `你刚才输出的 JSON 未通过 Schema 校验（${lastErr}）。请严格输出单个合法 JSON 对象，字段名与长度约束必须完全符合要求。`,
                },
              ];

        let collected = "";
        for await (const chunk of streamCompletion({
          provider: target.provider,
          model: target.model,
          thinkingLevel: target.thinkingLevel,
          messages: attemptMessages,
          temperature: 0.1,
          maxTokens: 1600,
          signal: input.signal,
        })) {
          if (chunk.type === "delta") collected += chunk.text;
        }
        lastRaw = stripThinkTags(collected);
        try {
          const json = JSON.parse(stripJsonFence(lastRaw)) as unknown;
          proposal = parseArcSummaryProposal(json);
          break;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }

      if (!proposal) {
        throw new MemoryApiError(
          422,
          "ARC_PROPOSAL_VALIDATION_FAILED",
          `Arc 归档提案连续两次未通过 JSON/Zod 校验：${lastErr}`,
          { rawOutput: lastRaw.slice(0, 1200) },
        );
      }
    }
  }

  return {
    startSeq: input.startSeq,
    endSeq: input.endSeq,
    sourceFingerprint,
    previousSummaryContent,
    proposal,
  };
}

/**
 * 作者审阅确认后，在单事务内二次核验实时 sourceFingerprint 并写入 summaries (level='arc', status='verified')，
 * 提交后立即刷盘 ledger/summaries.json。
 */
export function confirmArcCompaction(input: {
  novelId: string;
  startSeq: number;
  endSeq: number;
  expectedSourceFingerprint: string;
  proposal: unknown;
}): ConfirmArcCompactionResult {
  if (!isMemoryNovelExists(input.novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${input.novelId} 不存在`);
  }
  assertValidArcRange(input.startSeq, input.endSeq);

  let parsedProposal: ArcSummaryProposal;
  try {
    parsedProposal = parseArcSummaryProposal(input.proposal);
  } catch (err) {
    throw new MemoryApiError(
      422,
      "ARC_PROPOSAL_VALIDATION_FAILED",
      err instanceof Error ? err.message : String(err),
    );
  }

  const db = getBookMemoryDb(input.novelId);
  const result = memoryTx(db, () => {
    const { blockingChapters, existingSummary } = inspectArcRange(db, input.startSeq, input.endSeq);
    if (blockingChapters.length > 0) {
      throw new MemoryApiError(
        409,
        "ARC_UNIT_INCOMPLETE",
        `第 ${input.startSeq}–${input.endSeq} 章尚未全部核验完成，无法确认归档`,
        { blockingChapters },
      );
    }

    const liveFingerprint = computeArcSourceFingerprint(db, input.startSeq, input.endSeq);
    if (liveFingerprint !== input.expectedSourceFingerprint) {
      throw new MemoryApiError(
        409,
        "STALE_ARC_SOURCE",
        `第 ${input.startSeq}–${input.endSeq} 章的源章节在审阅期间已发生变化，请重新生成提案`,
        { expectedSourceFingerprint: input.expectedSourceFingerprint, liveSourceFingerprint: liveFingerprint },
      );
    }

    const content = formatArcSummaryContent(input.startSeq, input.endSeq, parsedProposal);
    const tokens = estimateTokens(content);
    const now = new Date().toISOString();

    let summaryId: string;
    if (existingSummary) {
      summaryId = existingSummary.id;
      db.prepare(`
        UPDATE summaries
        SET content = ?,
            token_estimate = ?,
            status = 'verified',
            updated_at = ?
        WHERE id = ?
      `).run(content, tokens, now, summaryId);
      // 防御性清理同区间任何冗余历史行，保证 (level='arc', start_seq, end_seq) 唯一
      db.prepare(`
        DELETE FROM summaries
        WHERE level = 'arc' AND start_seq = ? AND end_seq = ? AND id != ?
      `).run(input.startSeq, input.endSeq, summaryId);
    } else {
      summaryId = uid("sum");
      db.prepare(`
        INSERT INTO summaries (id, level, start_seq, end_seq, chapter_id, content, token_estimate, status, updated_at)
        VALUES (?, 'arc', ?, ?, NULL, ?, ?, 'verified', ?)
      `).run(summaryId, input.startSeq, input.endSeq, content, tokens, now);
    }

    return {
      status: "verified" as const,
      summaryId,
      startSeq: input.startSeq,
      endSeq: input.endSeq,
      content,
      sourceFingerprint: liveFingerprint,
    };
  });

  flushBookLedgerFromDb(input.novelId, db);
  return result;
}
