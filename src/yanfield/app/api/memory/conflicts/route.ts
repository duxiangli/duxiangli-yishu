import { NextResponse } from "next/server";
import { z } from "zod";
import { listBookConflictsForApi, scanBookConflictsForApi } from "@/lib/memory/extractor";
import { memoryJsonError } from "../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const resolutionEnum = z.enum(["open", "keep_new", "keep_old", "manual", "ignored", "all"]);

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const novelId = searchParams.get("novelId")?.trim() ?? "";
    if (!novelId) {
      return NextResponse.json(
        { error: { code: "INVALID_REQUEST", message: "缺少 novelId 参数" } },
        { status: 400 },
      );
    }
    const rawRes = searchParams.get("resolution")?.trim() || "open";
    const resolution = resolutionEnum.parse(rawRes);
    const chapterId = searchParams.get("chapterId")?.trim() || undefined;
    const rawLimit = searchParams.get("limit");
    const limit = rawLimit ? Math.max(1, Math.min(Number(rawLimit) || 100, 500)) : 100;

    const data = listBookConflictsForApi(novelId, { resolution, chapterId, limit });
    return NextResponse.json(data);
  } catch (error) {
    return memoryJsonError(error);
  }
}

const scanBodySchema = z.object({
  novelId: z.string().trim().min(1),
});

export async function POST(request: Request) {
  try {
    const body = scanBodySchema.parse(await request.json());
    const data = scanBookConflictsForApi(body.novelId);
    return NextResponse.json(data);
  } catch (error) {
    return memoryJsonError(error);
  }
}
