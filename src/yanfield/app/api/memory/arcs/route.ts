import { NextResponse } from "next/server";
import { listArcCompactionUnits } from "@/lib/memory/arc-compactor";
import { MemoryApiError } from "@/lib/memory/extractor";
import { memoryJsonError } from "../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const novelId = new URL(request.url).searchParams.get("novelId")?.trim();
    if (!novelId) {
      throw new MemoryApiError(400, "MISSING_NOVEL_ID", "缺少查询参数 novelId");
    }
    const data = listArcCompactionUnits(novelId);
    return NextResponse.json(data);
  } catch (error) {
    return memoryJsonError(error);
  }
}
