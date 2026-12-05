import { NextResponse } from "next/server";
import { readBody } from "@/app/api/_lib/http";
import {
  assertValidAliasEntityType,
  createEntityAlias,
  deleteEntityAlias,
  listEntityAliases,
  updateEntityAlias,
} from "@/lib/memory/aliases";
import { memoryJsonError } from "../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const novelId = url.searchParams.get("novelId")?.trim() ?? "";
    if (!novelId) {
      return NextResponse.json(
        { error: { code: "BAD_REQUEST", message: "缺少 novelId" } },
        { status: 400 },
      );
    }
    const entityId = url.searchParams.get("entityId")?.trim() || undefined;
    const rawType = url.searchParams.get("entityType")?.trim() || undefined;
    const entityType = rawType ? assertValidAliasEntityType(rawType) : undefined;
    const aliases = listEntityAliases(novelId, { entityId, entityType });
    return NextResponse.json({ aliases });
  } catch (error) {
    return memoryJsonError(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readBody(request);
    const novelId = typeof body.novelId === "string" ? body.novelId.trim() : "";
    if (!novelId) {
      return NextResponse.json(
        { error: { code: "BAD_REQUEST", message: "缺少 novelId" } },
        { status: 400 },
      );
    }
    const alias = createEntityAlias(novelId, {
      entityType: assertValidAliasEntityType(body.entityType),
      entityId: typeof body.entityId === "string" ? body.entityId : "",
      aliasText: typeof body.aliasText === "string" ? body.aliasText : "",
      isPrimary: typeof body.isPrimary === "boolean" ? body.isPrimary : undefined,
      isGeneric: typeof body.isGeneric === "boolean" ? body.isGeneric : undefined,
      isStopword: typeof body.isStopword === "boolean" ? body.isStopword : undefined,
      requireCooccurrence:
        typeof body.requireCooccurrence === "boolean" ? body.requireCooccurrence : undefined,
      minTriggerLen: typeof body.minTriggerLen === "number" ? body.minTriggerLen : undefined,
      weight: typeof body.weight === "number" ? body.weight : undefined,
    });
    return NextResponse.json({ alias }, { status: 201 });
  } catch (error) {
    return memoryJsonError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await readBody(request);
    const novelId = typeof body.novelId === "string" ? body.novelId.trim() : "";
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!novelId || !id) {
      return NextResponse.json(
        { error: { code: "BAD_REQUEST", message: "缺少 novelId 或 id" } },
        { status: 400 },
      );
    }
    const alias = updateEntityAlias(novelId, id, {
      aliasText: typeof body.aliasText === "string" ? body.aliasText : undefined,
      isPrimary: typeof body.isPrimary === "boolean" ? body.isPrimary : undefined,
      isGeneric: typeof body.isGeneric === "boolean" ? body.isGeneric : undefined,
      isStopword: typeof body.isStopword === "boolean" ? body.isStopword : undefined,
      requireCooccurrence:
        typeof body.requireCooccurrence === "boolean" ? body.requireCooccurrence : undefined,
      minTriggerLen: typeof body.minTriggerLen === "number" ? body.minTriggerLen : undefined,
      weight: typeof body.weight === "number" ? body.weight : undefined,
    });
    return NextResponse.json({ alias });
  } catch (error) {
    return memoryJsonError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const url = new URL(request.url);
    let novelId = url.searchParams.get("novelId")?.trim() ?? "";
    let id = url.searchParams.get("id")?.trim() ?? "";
    if (!novelId || !id) {
      try {
        const body = await readBody(request);
        if (!novelId && typeof body.novelId === "string") novelId = body.novelId.trim();
        if (!id && typeof body.id === "string") id = body.id.trim();
      } catch {
        /* empty body allowed if query params used */
      }
    }
    if (!novelId || !id) {
      return NextResponse.json(
        { error: { code: "BAD_REQUEST", message: "缺少 novelId 或 id" } },
        { status: 400 },
      );
    }
    deleteEntityAlias(novelId, id);
    return NextResponse.json({ deleted: true, id });
  } catch (error) {
    return memoryJsonError(error);
  }
}
