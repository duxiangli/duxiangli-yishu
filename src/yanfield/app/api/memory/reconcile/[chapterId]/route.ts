import { NextResponse } from "next/server";
import { getChapterReconcilePreviewForApi } from "@/lib/memory/extractor";
import { memoryJsonError } from "../../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ chapterId: string }> },
) {
  try {
    const { chapterId } = await context.params;
    const { searchParams } = new URL(request.url);
    const novelId = searchParams.get("novelId")?.trim() ?? "";
    if (!novelId) {
      return NextResponse.json(
        { error: { code: "INVALID_REQUEST", message: "缺少 novelId 参数" } },
        { status: 400 },
      );
    }
    const preview = getChapterReconcilePreviewForApi(novelId, chapterId);
    return NextResponse.json(preview);
  } catch (error) {
    return memoryJsonError(error);
  }
}
