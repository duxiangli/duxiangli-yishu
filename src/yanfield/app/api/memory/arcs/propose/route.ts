import { NextResponse } from "next/server";
import { z } from "zod";
import { proposeArcCompaction } from "@/lib/memory/arc-compactor";
import { memoryJsonError } from "../../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const proposeBodySchema = z.object({
  novelId: z.string().min(1),
  startSeq: z.number().int(),
  endSeq: z.number().int(),
});

export async function POST(request: Request) {
  try {
    const body = proposeBodySchema.parse(await request.json());
    const result = await proposeArcCompaction({
      novelId: body.novelId,
      startSeq: body.startSeq,
      endSeq: body.endSeq,
      signal: request.signal,
    });
    return NextResponse.json(result);
  } catch (error) {
    return memoryJsonError(error);
  }
}
