import { handle, ok } from "@/lib/api-utils";
import { search } from "@/lib/repo";
import { queryParam } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (request) => {
  const keyword = queryParam(request, "q")?.trim() ?? "";
  const novelId = queryParam(request, "novelId")?.trim() || undefined;
  return ok({ items: keyword ? search(keyword, novelId) : [] });
});
