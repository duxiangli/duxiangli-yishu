import { NextResponse } from "next/server";
import { readBody } from "@/app/api/_lib/http";
import { FeedSecurityError } from "@/lib/memes/adapters";
import { MemeLiveSyncError, syncLiveMemes } from "@/lib/memes/live-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    let body: Record<string, unknown> = {};
    try {
      body = await readBody(request);
    } catch {
      body = {};
    }
    const mode = body.mode === "auto" ? "auto" : "manual";
    const sourceIds = Array.isArray(body.sourceIds)
      ? body.sourceIds.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      : undefined;
    const force = body.force === true;
    const result = await syncLiveMemes({ mode, sourceIds, force });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof FeedSecurityError) {
      return NextResponse.json({ error: { code: error.code, message: error.message } }, { status: error.status });
    }
    if (error instanceof MemeLiveSyncError) {
      return NextResponse.json(
        {
          error: {
            code: error.code,
            message: error.message,
            ...(error.details ? { details: error.details } : {}),
          },
        },
        { status: error.status },
      );
    }
    return NextResponse.json(
      { error: { code: "MEME_SYNC_FAILED", message: error instanceof Error ? error.message : String(error) } },
      { status: 500 },
    );
  }
}
