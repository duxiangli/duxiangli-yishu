import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveBookConflictForApi } from "@/lib/memory/extractor";
import { memoryJsonError } from "../../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const resolveBodySchema = z.object({
  novelId: z.string().trim().min(1),
  resolution: z.enum(["keep_new", "keep_old", "manual", "ignored"]),
  note: z.string().trim().max(500).nullable().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ conflictId: string }> },
) {
  try {
    const { conflictId } = await context.params;
    const body = resolveBodySchema.parse(await request.json());
    const data = resolveBookConflictForApi(
      body.novelId,
      conflictId,
      body.resolution,
      body.note ?? null,
    );
    return NextResponse.json(data);
  } catch (error) {
    return memoryJsonError(error);
  }
}
