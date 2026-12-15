import { handle, ok } from "@/lib/api-utils";
import { getStats } from "@/lib/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async () => ok(getStats()));
