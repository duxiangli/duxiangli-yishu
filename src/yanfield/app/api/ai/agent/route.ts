import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiError, handle, ok } from "@/lib/api-utils";
import { readBody, requireQueryParam } from "@/app/api/_lib/http";
import { backgroundSseResponse, linkedSignal, sseResponse } from "../sse";
import { startBackgroundAgentRun } from "@/lib/ai/agent/background";
import { listRuns } from "@/lib/ai/agent/store";
import type { AgentRequest } from "@/lib/ai/agent/types";
import {
  assertRepairRoundAllowed,
  RepairLimitError,
  runCriticSurgicalRepair,
} from "@/lib/ai/agent/v2/repair";
import { MAX_CONTEXT_BUDGET, MAX_OUTPUT_TOKENS } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const flagField = z.boolean().optional();
const requiredFlag = z.boolean();
const nonEmptyTrimmed = z.string().trim().min(1);
const nonEmptyTrimmedField = nonEmptyTrimmed.optional();
const trimmedField = (cap: number) => z.string().trim().min(1).max(cap).optional();
const trimmedTextField = (cap: number) => z.string().trim().max(cap).optional();
const textField = (cap: number) => z.string().max(cap).optional();
const boundedText = (min: number, cap: number) => z.string().min(min).max(cap);
const trimmedBoundedText = (min: number, cap: number) => z.string().trim().min(min).max(cap);
const positiveIntField = z.number().int().min(1);
const boundedOptionalList = <T extends z.ZodTypeAny>(item: T, cap: number) =>
  z.array(item).max(cap).optional();
const cappedIdList = (count: number, textCap: number) =>
  boundedOptionalList(boundedText(1, textCap), count);
const intField = (min: number, max: number) => z.number().int().min(min).max(max);

const criticIssueSchema = z.object({
  type: z.enum([
    "epistemic_leak",
    "state_contradiction",
    "lock_conflict",
    "ooc",
    "pacing",
    "anachronism_term",
    "pov_violation",
    "information_source_gap",
    "ooc_voice_drift",
    "motivation_gap",
    "pacing_redundancy",
  ]),
  severity: z.enum(["high", "medium", "low"]),
  quote: z.string().optional(),
  reason: z.string(),
  fixHint: z.string(),
});

const criticReportSchema = z.object({
  tier: z.enum(["rule_only", "hybrid"]).optional(),
  passed: requiredFlag,
  score: z.number(),
  usedModelReview: flagField,
  issues: z.array(criticIssueSchema),
});

const criticRepairSchema = z.object({
  action: z.literal("critic_repair"),
  bookId: nonEmptyTrimmedField,
  novelId: nonEmptyTrimmedField,
  chapterId: z.string().nullable().optional(),
  draftText: boundedText(1, 100_000),
  criticReport: criticReportSchema,
  repairRound: z.number().int().optional(),
  selection: textField(30_000),
  profileId: trimmedField(80),
  castEntityIds: cappedIdList(60, 128),
  povCharacterName: trimmedTextField(60),
});

const snapshotSchema = z.object({
  kind: z.enum(["world", "character", "location", "foreshadow"]),
  id: z.string().nullable(),
  fields: z.record(z.string(), z.unknown()),
});

const historyTurnSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().max(100000),
});

const mentionSchema = z.object({ type: z.string(), id: z.string(), label: z.string() });

const beatSchema = z.object({
  order: positiveIntField,
  goal: boundedText(1, 300),
  participants: z.array(z.string().max(60)).default([]),
  conflict: boundedText(1, 300),
  epistemicGuardrails: z.array(z.string().max(200)).default([]),
});

const selectionReferenceSchema = z.object({
  chapterTitle: z.string().max(1000),
  from: z.number().int().nonnegative(),
  to: z.number().int().positive(),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
});

const memesSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(20),
  intensity: z.enum(["light", "medium", "heavy"]).optional(),
  adaptation: z.enum(["auto", "direct", "adapted"]).optional(),
  characterId: z.string().nullable().optional(),
});

const contextField = z
  .object({
    contextBudget: intField(0, MAX_CONTEXT_BUDGET),
    maxTokens: intField(0, MAX_OUTPUT_TOKENS),
    includeNovelOutline: requiredFlag,
    includeVolumeOutline: requiredFlag,
    includeChapterBlueprint: requiredFlag,
    includeChapterSummaries: intField(0, 100),
    chapterSummaryMode: z.enum(["summary", "tail"]),
    includeArchives: requiredFlag,
    archiveDepth: intField(0, 100),
    includeCharacters: requiredFlag,
    characterDetail: z.enum(["brief", "standard", "full"]),
    includeWorld: requiredFlag,
    includeForeshadows: requiredFlag,
    includeStyleGuide: requiredFlag,
    includeSelection: requiredFlag,
    customInstruction: z.string().max(12000),
  })
  .partial()
  .optional();

const agentBodySchema = z.object({
  sessionId: z.string().optional(),
  agentId: z.string().optional(),
  novelId: z.string().min(1),
  chapterId: z.string().nullable().optional(),
  message: trimmedBoundedText(1, 60000),
  history: boundedOptionalList(historyTurnSchema, 50),
  snapshot: snapshotSchema.optional(),
  retryRunId: z.string().optional(),
  previousRunId: z.string().optional(),
  mentions: boundedOptionalList(mentionSchema, 30),
  writingPreset: z.enum(["continue", "expand", "polish", "deai"]).optional(),
  locale: z.enum(["zh", "en"]).optional(),
  selection: textField(30000),
  scenePackText: textField(12000),
  excludedTagIds: cappedIdList(200, 160),
  castEntityIds: cappedIdList(60, 128),
  mode: z.enum(["character_epistemic_rewrite", "local_rewrite"]).optional(),
  allowConflictBacklogOverride: flagField,
  profileId: trimmedField(200),
  model: trimmedField(160),
  skill: z
    .enum([
      "chief_editor",
      "scene_writer",
      "continuity_auditor",
      "character_polish",
      "plot_architect",
      "research_qa",
    ])
    .optional(),
  chiefEditorPreset: z
    .enum(["auto", "full_refine", "deep_audit", "rewrite_polish"])
    .optional(),
  pauseOnMajorFork: flagField,
  resumeFromRunId: trimmedField(120),
  patchOnly: z.boolean().optional(),
  skipReadTools: z.boolean().optional(),
  enableBeatPlan: flagField,
  approvedBeats: boundedOptionalList(beatSchema, 12),
  composeMode: z.enum(["whole_chapter", "beat_by_beat"]).optional(),
  enableCritic: flagField,
  enableSemanticCritic: flagField,
  povCharacterName: trimmedTextField(60),
  maxSteps: intField(1, 10).optional(),
  allowMcp: flagField,
  memes: memesSchema.optional(),
  selectionReference: selectionReferenceSchema.optional(),
  context: contextField,
});

async function handleCriticRepair(request: Request, body: unknown): Promise<Response> {
  const checked = criticRepairSchema.safeParse(body);
  if (!checked.success) {
    throw new ApiError("自修参数无效：" + checked.error.issues[0].message, 400);
  }
  const data = checked.data;
  const novelId = (data.bookId ?? data.novelId ?? "").trim();
  if (!novelId) throw new ApiError("缺少 bookId / novelId", 400);

  try {
    assertRepairRoundAllowed(data.repairRound);
  } catch (failure) {
    if (!(failure instanceof RepairLimitError)) throw failure;
    return NextResponse.json(
      { error: { code: failure.code, message: failure.message } },
      { status: 400 },
    );
  }

  return sseResponse((signal) =>
    runCriticSurgicalRepair({
      signal: linkedSignal(request, signal),
      povCharacterName: data.povCharacterName,
      castEntityIds: data.castEntityIds,
      profileId: data.profileId,
      selection: data.selection,
      repairRound: data.repairRound ?? 1,
      criticReport: data.criticReport,
      draftText: data.draftText,
      chapterId: data.chapterId ?? null,
      novelId,
    }),
  );
}

export const GET = handle(async (request) => {
  const novelId = requireQueryParam(request, "novelId", "作品");
  return ok({ items: listRuns(novelId) });
});

export const POST = handle(async (request) => {
  const body = await readBody(request);
  const action = (body as { action?: unknown }).action;

  if (body && typeof body === "object" && action === "critic_repair") {
    return handleCriticRepair(request, body);
  }

  const parsed = agentBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError("任务参数无效：" + parsed.error.issues[0].message, 400);
  }
  const input = parsed.data;
  // 后台续跑：SSE 断流只退订，显式 cancel 才中断（见 /api/ai/agent/runs/:runId/cancel）
  return backgroundSseResponse(
    startBackgroundAgentRun({
      ...input,
      agentId: input.agentId as AgentRequest["agentId"],
    }),
  );
});
