import { NextResponse } from "next/server";
import { z } from "zod";
import {
  confirmChapterMemoryDiff,
  getChapterDiffForReview,
  MemoryApiError,
  rejectChapterMemoryDiff,
} from "@/lib/memory/extractor";
import {
  extractionEntityOpSchema,
  extractionHookOpSchema,
  extractionKnowledgeEdgeSchema,
  proposedNewFactSchema,
} from "@/lib/memory/schema";
import { memoryJsonError } from "../../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const confirmBodySchema = z.object({
  novelId: z.string().min(1),
  diffId: z.string().min(1).optional(),
  expectedContentHash: z.string().min(1).optional(),
  time_cursor_delta: z.string().trim().max(80).nullable().optional(),
  touched_entity_ids: z.array(z.string().min(1)).optional(),
  entity_ops: z.array(extractionEntityOpSchema).default([]),
  new_facts: z.array(proposedNewFactSchema).default([]),
  knowledge_edges: z.array(extractionKnowledgeEdgeSchema).default([]),
  hook_ops: z.array(extractionHookOpSchema).default([]),
  summary_200: z.string().trim().max(280).optional(),
  proposed_summary_200: z.string().trim().max(280).optional(),
  reviewDurationMs: z.number().int().min(0).max(86_400_000).optional(),
});

export async function GET(
  request: Request,
  context: { params: Promise<{ chapterId: string }> },
) {
  try {
    const { chapterId } = await context.params;
    const novelId = new URL(request.url).searchParams.get("novelId")?.trim();
    if (!novelId) {
      throw new MemoryApiError(400, "MISSING_NOVEL_ID", "缺少查询参数 novelId");
    }
    const data = getChapterDiffForReview(novelId, chapterId);
    return NextResponse.json(data);
  } catch (error) {
    return memoryJsonError(error);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ chapterId: string }> },
) {
  try {
    const { chapterId } = await context.params;
    const json = (await request.json()) as unknown;
    const body = confirmBodySchema.parse(json);
    const result = confirmChapterMemoryDiff(body.novelId, chapterId, {
      diffId: body.diffId,
      expectedContentHash: body.expectedContentHash,
      time_cursor_delta: body.time_cursor_delta,
      touched_entity_ids: body.touched_entity_ids,
      entity_ops: body.entity_ops,
      new_facts: body.new_facts,
      knowledge_edges: body.knowledge_edges,
      hook_ops: body.hook_ops,
      summary_200: body.summary_200 ?? body.proposed_summary_200 ?? "",
      reviewDurationMs: body.reviewDurationMs,
    });
    return NextResponse.json(result);
  } catch (error) {
    return memoryJsonError(error);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ chapterId: string }> },
) {
  try {
    const { chapterId } = await context.params;
    const url = new URL(request.url);
    let novelId = url.searchParams.get("novelId")?.trim() ?? "";
    if (!novelId) {
      try {
        const body = (await request.json()) as { novelId?: string };
        if (typeof body?.novelId === "string") novelId = body.novelId.trim();
      } catch {
        /* ignore empty body */
      }
    }
    if (!novelId) {
      throw new MemoryApiError(400, "MISSING_NOVEL_ID", "缺少参数 novelId");
    }
    const result = rejectChapterMemoryDiff(novelId, chapterId);
    return NextResponse.json(result);
  } catch (error) {
    return memoryJsonError(error);
  }
}
