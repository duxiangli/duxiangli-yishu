import { handle } from "@/lib/api-utils";
import { readBlueprintCollection } from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (request) => readBlueprintCollection(request));
