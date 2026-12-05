import { NextResponse } from "next/server";
import { z } from "zod";
import { confirmArcCompaction } from "@/lib/memory/arc-compactor";
import { memoryJsonError } from "../../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const confirmBodySchema = z.object({
  novelId: z.string().min(1),
  startSeq: z.number().int(),
  endSeq: z.number().int(),
  expectedSourceFingerprint: z.string().min(1),
  proposal: z.unknown(),
});

export async function POST(request: Request) {
  try {
    const body = confirmBodySchema.parse(await request.json());
    const result = confirmArcCompaction({
      novelId: body.novelId,
      startSeq: body.startSeq,
      endSeq: body.endSeq,
      expectedSourceFingerprint: body.expectedSourceFingerprint,
      proposal: body.proposal,
    });
    return NextResponse.json(result);
  } catch (error) {
    return memoryJsonError(error);
  }
}
