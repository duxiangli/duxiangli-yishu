import { handle, ok } from "@/lib/api-utils";
import { SCHEMA_VERSION } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 公开健康检查：只回状态与 schema 版本，不暴露路径与任何书稿数据。 */
export const GET = handle(async () =>
  ok({ ok: true, status: "ok", schemaVersion: SCHEMA_VERSION, time: new Date().toISOString() }),
);
