import { handle, ok } from "@/lib/api-utils";
import { readBody, requireString } from "@/app/api/_lib/http";
import { createChapterVersion, listChapterVersions } from "@/lib/db/chapter-versions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle<{ id: string }>((_request, { params }) =>
  ok({ items: listChapterVersions(params.id) }),
);

export const POST = handle<{ id: string }>(async (request, { params }) => {
  const expected = requireString(await readBody(request), "expectedUpdatedAt", "expectedUpdatedAt");
  return ok(createChapterVersion(params.id, expected), { status: 201 });
});
