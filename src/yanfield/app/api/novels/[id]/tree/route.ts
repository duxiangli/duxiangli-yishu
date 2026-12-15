import { handle, notFound, ok } from "@/lib/api-utils";
import { getChapter, getNovelTree } from "@/lib/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle<{ id: string }>(async (request, { params }) => {
  const search = new URL(request.url).searchParams;
  const tree = getNovelTree(params.id, search.get("view") !== "summary");
  if (!tree) return notFound("作品不存在");

  const chapterId = search.get("chapterId");
  if (!chapterId) return ok(tree);
  const listed = [...tree.volumes.flatMap((volume) => volume.chapters), ...tree.looseChapters];
  const selected = listed.some((chapter) => chapter.id === chapterId) ? getChapter(chapterId) : undefined;
  return ok({ ...tree, selectedChapter: selected?.novelId === params.id ? selected : null });
});
