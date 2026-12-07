import { NextResponse } from "next/server";
import { readBody } from "@/app/api/_lib/http";
import { FeedSecurityError } from "@/lib/memes/adapters";
import { MemeLiveSyncError, pullMemeHistory } from "@/lib/memes/live-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await readBody(request);
    const mode = body.mode === "catalog" || body.mode === "remote_archive" ? body.mode : null;
    if (!mode) {
      return NextResponse.json(
        { error: { code: "INVALID_PULL_MODE", message: "mode 仅支持 catalog 或 remote_archive" } },
        { status: 400 },
      );
    }
    const result = await pullMemeHistory({
      mode,
      novelId: typeof body.novelId === "string" && body.novelId.trim() ? body.novelId.trim() : null,
      catalogIds: Array.isArray(body.catalogIds)
        ? body.catalogIds.filter((id): id is string => typeof id === "string")
        : undefined,
      sourceId: typeof body.sourceId === "string" ? body.sourceId.trim() : undefined,
      date: typeof body.date === "string" ? body.date.trim() : undefined,
      yearMonth: typeof body.yearMonth === "string" ? body.yearMonth.trim() : undefined,
      selectedTitles: Array.isArray(body.selectedTitles)
        ? body.selectedTitles.filter((t): t is string => typeof t === "string")
        : undefined,
      previewOnly: body.previewOnly === true,
      enableImported: body.enableImported !== false,
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof FeedSecurityError) {
      return NextResponse.json(
        { error: { code: error.code, message: error.message } },
        { status: error.status },
      );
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
      { error: { code: "MEME_HISTORY_PULL_ERROR", message: error instanceof Error ? error.message : String(error) } },
      { status: 500 },
    );
  }
}
