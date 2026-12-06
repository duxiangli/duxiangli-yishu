import { NextResponse } from "next/server";
import { readBody } from "@/app/api/_lib/http";
import { enrichMemesToCards, MemeLiveSyncError } from "@/lib/memes/live-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await readBody(request);
    const memeIds = Array.isArray(body.memeIds)
      ? body.memeIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : [];
    const enriched = await enrichMemesToCards(memeIds);
    return NextResponse.json({ items: enriched });
  } catch (error) {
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
      { error: { code: "MEME_ENRICH_FAILED", message: error instanceof Error ? error.message : String(error) } },
      { status: 500 },
    );
  }
}
