import { NextResponse } from "next/server";
import { z } from "zod";
import { extractChapterMemoryDiff } from "@/lib/memory/extractor";
import { memoryJsonError } from "../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const extractBodySchema = z.object({
  novelId: z.string().min(1),
  chapterId: z.string().min(1),
  trigger: z.enum(["manual", "auto_switch", "finalize"]).optional().default("manual"),
  minCharDeltaOverride: z.number().int().min(50).max(2000).optional(),
  force: z.boolean().optional(),
  forceReextract: z.boolean().optional(),
});

export async function POST(request: Request) {
  try {
    const json = (await request.json()) as unknown;
    const body = extractBodySchema.parse(json);
    const result = await extractChapterMemoryDiff({
      novelId: body.novelId,
      chapterId: body.chapterId,
      trigger: body.trigger,
      minCharDeltaOverride: body.minCharDeltaOverride,
      force: body.force ?? body.forceReextract ?? false,
      signal: request.signal,
    });
    return NextResponse.json(result);
  } catch (error) {
    return memoryJsonError(error);
  }
}
