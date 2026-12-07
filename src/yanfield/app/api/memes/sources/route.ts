import { NextResponse } from "next/server";
import { readBody } from "@/app/api/_lib/http";
import { FeedSecurityError } from "@/lib/memes/adapters";
import {
  addCustomMemeSource,
  deleteCustomMemeSource,
  getMemeLiveSyncSummary,
  MemeLiveSyncError,
  patchMemeLiveSyncSources,
} from "@/lib/memes/live-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function memeErrorResponse(error: unknown) {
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
    { error: { code: "MEME_SOURCES_ERROR", message: error instanceof Error ? error.message : String(error) } },
    { status: 500 },
  );
}

export async function GET() {
  try {
    return NextResponse.json(getMemeLiveSyncSummary());
  } catch (error) {
    return memeErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readBody(request);
    const source = await addCustomMemeSource({
      name: typeof body.name === "string" ? body.name : "",
      kind: body.kind === "rss" || body.kind === "custom_json" ? body.kind : ("invalid" as "rss"),
      primaryUrl: typeof body.primaryUrl === "string" ? body.primaryUrl : "",
      fallbackUrl: typeof body.fallbackUrl === "string" ? body.fallbackUrl : null,
      historyArchiveUrl: typeof body.historyArchiveUrl === "string" ? body.historyArchiveUrl : null,
      enabled: body.enabled !== false,
    });
    return NextResponse.json({ source }, { status: 201 });
  } catch (error) {
    return memeErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await readBody(request);
    const summary = await patchMemeLiveSyncSources({
      liveSyncEnabled: typeof body.liveSyncEnabled === "boolean" ? body.liveSyncEnabled : undefined,
      syncIntervalMinutes: typeof body.syncIntervalMinutes === "number" ? body.syncIntervalMinutes : undefined,
      retentionDays: typeof body.retentionDays === "number" ? body.retentionDays : undefined,
      archivePoolLimit: typeof body.archivePoolLimit === "number" ? body.archivePoolLimit : undefined,
      sourceId: typeof body.sourceId === "string" ? body.sourceId.trim() : undefined,
      enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
      name: typeof body.name === "string" ? body.name : undefined,
      primaryUrl: typeof body.primaryUrl === "string" ? body.primaryUrl : undefined,
      fallbackUrl: body.fallbackUrl === undefined ? undefined : (typeof body.fallbackUrl === "string" ? body.fallbackUrl : null),
      historyArchiveUrl: body.historyArchiveUrl === undefined ? undefined : (typeof body.historyArchiveUrl === "string" ? body.historyArchiveUrl : null),
      cookie: body.cookie === undefined ? undefined : (typeof body.cookie === "string" ? body.cookie : null),
    });
    return NextResponse.json(summary);
  } catch (error) {
    return memeErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const url = new URL(request.url);
    let sourceId = url.searchParams.get("sourceId")?.trim() ?? url.searchParams.get("id")?.trim() ?? "";
    if (!sourceId) {
      try {
        const body = await readBody(request);
        if (typeof body.sourceId === "string") sourceId = body.sourceId.trim();
        else if (typeof body.id === "string") sourceId = body.id.trim();
      } catch {
        /* empty body ok when query param given */
      }
    }
    if (!sourceId) {
      return NextResponse.json(
        { error: { code: "BAD_REQUEST", message: "缺少 sourceId" } },
        { status: 400 },
      );
    }
    deleteCustomMemeSource(sourceId);
    return NextResponse.json({ deleted: true, sourceId });
  } catch (error) {
    return memeErrorResponse(error);
  }
}
