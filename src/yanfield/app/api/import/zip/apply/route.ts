import { NextResponse } from "next/server";
import { readBody } from "@/app/api/_lib/http";
import { ImportError } from "@/lib/import/types";
import { applyProjectZipAnalysis } from "@/lib/import/zip-apply";
import type { ZipApplyOverride, ZipApplyRequest } from "@/lib/import/zip-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await readBody(request);
    const req: ZipApplyRequest = {
      analysisId: typeof body.analysisId === "string" ? body.analysisId : "",
      targetMode: body.targetMode === "merge_book" ? "merge_book" : "new_book",
      targetBookId: typeof body.targetBookId === "string" ? body.targetBookId.trim() || undefined : undefined,
      bookTitle: typeof body.bookTitle === "string" ? body.bookTitle.trim() || undefined : undefined,
      overrides: Array.isArray(body.overrides) ? (body.overrides as ZipApplyOverride[]) : [],
    };
    const result = applyProjectZipAnalysis(req);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof ImportError) {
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
      {
        error: {
          code: "ZIP_APPLY_ERROR",
          message: error instanceof Error ? error.message : String(error),
        },
      },
      { status: 500 },
    );
  }
}
