import { NextResponse } from "next/server";
import { queryParam } from "@/app/api/_lib/http";
import { browseMemeHistory, MemeLiveSyncError } from "@/lib/memes/live-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const result = browseMemeHistory({
      novelId: queryParam(request, "novelId") ?? null,
      era: queryParam(request, "era"),
      category: queryParam(request, "category"),
      group: queryParam(request, "group"),
      genre: queryParam(request, "genre"),
      q: queryParam(request, "q"),
      dateFrom: queryParam(request, "dateFrom"),
      dateTo: queryParam(request, "dateTo"),
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof MemeLiveSyncError) {
      return NextResponse.json(
        { error: { code: error.code, message: error.message } },
        { status: error.status },
      );
    }
    return NextResponse.json(
      { error: { code: "MEME_HISTORY_ERROR", message: error instanceof Error ? error.message : String(error) } },
      { status: 500 },
    );
  }
}
