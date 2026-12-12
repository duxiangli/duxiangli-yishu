import { NextResponse } from "next/server";
import { ApiError, handle, ok } from "@/lib/api-utils";
import { readBody, requireQueryParam } from "@/app/api/_lib/http";
import { backgroundSseResponse, sseResponse, linkedSignal } from "../sse";
import { startBackgroundAgentRun } from "@/lib/ai/agent/background";
import { listRuns } from "@/lib/ai/agent/store";
import type { AgentRequest } from "@/lib/ai/agent/types";
import {
  assertRepairRoundAllowed,
  RepairLimitError,
  runCriticSurgicalRepair,
} from "@/lib/ai/agent/v2/repair";
import { MAX_CONTEXT_BUDGET, MAX_OUTPUT_TOKENS } from "@/lib/types";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (request) =>
  ok({ items: listRuns(requireQueryParam(request, "novelId", "作品")) }),
);

const criticRepairSchema = z.object({
  action: z.literal("critic_repair"),
  bookId: z.string().trim().min(1).optional(),
  novelId: z.string().trim().min(1).optional(),
  chapterId: z.string().nullable().optional(),
  draftText: z.string().min(1).max(100_000),
  criticReport: z.object({
    tier: z.enum(["rule_only", "hybrid"]).optional(),
    passed: z.boolean(),
    score: z.number(),
    usedModelReview: z.boolean().optional(),
    issues: z.array(
      z.object({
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
      }),
    ),
  }),
  repairRound: z.number().int().optional(),
  selection: z.string().max(30_000).optional(),
  profileId: z.string().trim().min(1).max(80).optional(),
  castEntityIds: z.array(z.string().min(1).max(128)).max(60).optional(),
  povCharacterName: z.string().trim().max(60).optional(),
});

export const POST = handle(async (request) => {
  const body = await readBody(request);

  // A-3 服务端硬限 1 轮外科定向自修分支
  if (body && typeof body === "object" && (body as { action?: unknown }).action === "critic_repair") {
    const parsedRepair = criticRepairSchema.safeParse(body);
    if (!parsedRepair.success) {
      throw new ApiError("自修参数无效：" + parsedRepair.error.issues[0].message, 400);
    }
    const data = parsedRepair.data;
    const novelId = (data.bookId ?? data.novelId ?? "").trim();
    if (!novelId) throw new ApiError("缺少 bookId / novelId", 400);
    try {
      assertRepairRoundAllowed(data.repairRound);
    } catch (err) {
      if (err instanceof RepairLimitError) {
        return NextResponse.json(
          { error: { code: err.code, message: err.message } },
          { status: 400 },
        );
      }
      throw err;
    }
    return sseResponse(
      (signal) =>
        runCriticSurgicalRepair({
          novelId,
          chapterId: data.chapterId ?? null,
          draftText: data.draftText,
          criticReport: data.criticReport,
          repairRound: data.repairRound ?? 1,
          selection: data.selection,
          profileId: data.profileId,
          castEntityIds: data.castEntityIds,
          povCharacterName: data.povCharacterName,
          signal: linkedSignal(request, signal),
        }),
    );
  }

  const params = z
    .object({
      sessionId: z.string().optional(),
      agentId: z.string().optional(),
      novelId: z.string().min(1),
      chapterId: z.string().nullable().optional(),
      message: z.string().trim().min(1).max(60000),
      history: z
        .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(100000) }))
        .max(50)
        .optional(),
      snapshot: z
        .object({
          kind: z.enum(["world", "character", "location", "foreshadow"]),
          id: z.string().nullable(),
          fields: z.record(z.string(), z.unknown()),
        })
        .optional(),
      retryRunId: z.string().optional(),
      previousRunId: z.string().optional(),
      mentions: z.array(z.object({ type: z.string(), id: z.string(), label: z.string() })).max(30).optional(),
      writingPreset: z.enum(["continue", "expand", "polish", "deai"]).optional(),
      locale: z.enum(["zh", "en"]).optional(),
      selection: z.string().max(30000).optional(),
      scenePackText: z.string().max(12000).optional(),
      excludedTagIds: z.array(z.string().min(1).max(160)).max(200).optional(),
      castEntityIds: z.array(z.string().min(1).max(128)).max(60).optional(),
      mode: z.enum(["character_epistemic_rewrite", "local_rewrite"]).optional(),
      allowConflictBacklogOverride: z.boolean().optional(),
      profileId: z.string().trim().min(1).max(200).optional(),
      model: z.string().trim().min(1).max(160).optional(),
      skill: z
        .enum(["chief_editor", "scene_writer", "continuity_auditor", "character_polish", "plot_architect", "research_qa"])
        .optional(),
      chiefEditorPreset: z.enum(["auto", "full_refine", "deep_audit", "rewrite_polish"]).optional(),
      pauseOnMajorFork: z.boolean().optional(),
      resumeFromRunId: z.string().trim().min(1).max(120).optional(),
      patchOnly: z.boolean().optional(),
      skipReadTools: z.boolean().optional(),
      enableBeatPlan: z.boolean().optional(),
      approvedBeats: z
        .array(
          z.object({
            order: z.number().int().min(1),
            goal: z.string().min(1).max(300),
            participants: z.array(z.string().max(60)).default([]),
            conflict: z.string().min(1).max(300),
            epistemicGuardrails: z.array(z.string().max(200)).default([]),
          }),
        )
        .max(12)
        .optional(),
      composeMode: z.enum(["whole_chapter", "beat_by_beat"]).optional(),
      enableCritic: z.boolean().optional(),
      enableSemanticCritic: z.boolean().optional(),
      povCharacterName: z.string().trim().max(60).optional(),
      maxSteps: z.number().int().min(1).max(10).optional(),
      allowMcp: z.boolean().optional(),
      memes: z
        .object({
          ids: z.array(z.string().min(1)).min(1).max(20),
          intensity: z.enum(["light", "medium", "heavy"]).optional(),
          adaptation: z.enum(["auto", "direct", "adapted"]).optional(),
          characterId: z.string().nullable().optional(),
        })
        .optional(),
      selectionReference: z
        .object({
          chapterTitle: z.string().max(1000),
          from: z.number().int().nonnegative(),
          to: z.number().int().positive(),
          startLine: z.number().int().positive(),
          endLine: z.number().int().positive(),
        })
        .optional(),
      context: z
        .object({
          contextBudget: z.number().int().min(0).max(MAX_CONTEXT_BUDGET),
          maxTokens: z.number().int().min(0).max(MAX_OUTPUT_TOKENS),
          includeNovelOutline: z.boolean(),
          includeVolumeOutline: z.boolean(),
          includeChapterBlueprint: z.boolean(),
          includeChapterSummaries: z.number().int().min(0).max(100),
          chapterSummaryMode: z.enum(["summary", "tail"]),
          includeArchives: z.boolean(),
          archiveDepth: z.number().int().min(0).max(100),
          includeCharacters: z.boolean(),
          characterDetail: z.enum(["brief", "standard", "full"]),
          includeWorld: z.boolean(),
          includeForeshadows: z.boolean(),
          includeStyleGuide: z.boolean(),
          includeSelection: z.boolean(),
          customInstruction: z.string().max(12000),
        })
        .partial()
        .optional(),
    })
    .safeParse(body);
  if (!params.success) throw new ApiError("任务参数无效：" + params.error.issues[0].message, 400);
  const parsed = params.data;
  // 后台续跑：SSE 断流只退订，显式 cancel 才中断（见 /api/ai/agent/runs/:runId/cancel）
  return backgroundSseResponse(
    startBackgroundAgentRun({ ...parsed, agentId: parsed.agentId as AgentRequest["agentId"] }),
  );
});
