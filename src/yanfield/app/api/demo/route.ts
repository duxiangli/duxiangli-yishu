import { bad, handle, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { readOptionalBody, type Json } from "@/app/api/_lib/http";
import { resetDemo, seedDemo } from "@/lib/seed";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function wantsReset(payload: Json): boolean {
  return payload.reset === true || payload.reset === "true";
}

export const POST = handle(async (request) => {
  const payload = await readOptionalBody(request);
  if (!wantsReset(payload)) return ok(seedDemo(), { status: 201 });

  const { novelId } = resetDemo();
  const created = repo.getNovel(novelId);
  if (!created) return bad("示例作品创建失败", 500);
  return ok(created, { status: 201 });
});
