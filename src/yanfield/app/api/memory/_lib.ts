import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { AliasApiError } from "@/lib/memory/aliases";
import { MemoryConflictError } from "@/lib/memory/conflicts";
import { ExtractionGuardError } from "@/lib/memory/extraction-guards";
import { MemoryApiError } from "@/lib/memory/extractor";
import { MemoryStateError } from "@/lib/memory/state-machine";

export function memoryJsonError(error: unknown) {
  if (error instanceof MemoryApiError || error instanceof AliasApiError || error instanceof ExtractionGuardError) {
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      },
      { status: error.status },
    );
  }
  if (error instanceof MemoryConflictError) {
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      },
      { status: error.statusCode },
    );
  }
  if (error instanceof MemoryStateError) {
    const status =
      error.code === "EXTRACTION_LOCKED_OR_INVALID_STATE" ||
      error.code === "EXTRACTION_LOCK_MISMATCH" ||
      error.code === "STALE_CONTENT_HASH" ||
      error.code === "INVALID_STATE_TRANSITION"
        ? 409
        : error.code === "CHAPTER_NOT_FOUND" || error.code === "DIFF_NOT_FOUND"
          ? 404
          : 400;
    return NextResponse.json(
      { error: { code: error.code, message: error.message } },
      { status },
    );
  }
  if (error instanceof ZodError) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_REQUEST",
          message: error.issues[0]?.message ?? "请求参数校验失败",
          details: error.issues,
        },
      },
      { status: 400 },
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return NextResponse.json(
    { error: { code: "INTERNAL_ERROR", message } },
    { status: 500 },
  );
}
