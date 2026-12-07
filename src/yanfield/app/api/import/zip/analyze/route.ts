import { NextResponse } from "next/server";
import { ImportError } from "@/lib/import/types";
import { analyzeProjectZip } from "@/lib/import/zip-ai-analyzer";
import { readProjectZip } from "@/lib/import/zip-reader";
import type { ZipAnalysisMode } from "@/lib/import/zip-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_UPLOAD_ZIP_BYTES = 50 * 1024 * 1024; // 50 MB raw zip upload cap

function zipErrorResponse(error: unknown) {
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
        code: "ZIP_ANALYZE_ERROR",
        message: error instanceof Error ? error.message : String(error),
      },
    },
    { status: 500 },
  );
}

export async function POST(request: Request) {
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.includes("multipart/form-data")) {
      return NextResponse.json(
        { error: { code: "INVALID_CONTENT_TYPE", message: "请使用 multipart/form-data 上传 .zip 文件" } },
        { status: 400 },
      );
    }

    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: { code: "MISSING_ZIP_FILE", message: "请上传 .zip 压缩包文件" } },
        { status: 400 },
      );
    }

    const fileName = file.name || "project.zip";
    if (!fileName.toLowerCase().endsWith(".zip")) {
      return NextResponse.json(
        { error: { code: "INVALID_ZIP_EXTENSION", message: "仅支持 .zip 格式的书稿工程包" } },
        { status: 400 },
      );
    }

    if (file.size <= 0) {
      return NextResponse.json(
        { error: { code: "ZIP_EMPTY", message: "上传的 .zip 文件为空" } },
        { status: 400 },
      );
    }
    if (file.size > MAX_UPLOAD_ZIP_BYTES) {
      return NextResponse.json(
        { error: { code: "ZIP_TOO_LARGE", message: "上传的 .zip 文件超过 50MB 上限" } },
        { status: 413 },
      );
    }

    const rawMode = String(form.get("mode") ?? "ai").trim().toLowerCase();
    const mode: ZipAnalysisMode = rawMode === "rule_only" ? "rule_only" : "ai";

    const bytes = new Uint8Array(await file.arrayBuffer());
    const zipResult = readProjectZip(bytes);
    const preview = await analyzeProjectZip({
      fileName,
      zipResult,
      mode,
    });

    return NextResponse.json(preview);
  } catch (error) {
    return zipErrorResponse(error);
  }
}
