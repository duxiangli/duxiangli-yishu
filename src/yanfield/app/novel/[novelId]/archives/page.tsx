import { redirect } from "next/navigation";

type ParamValue = string | string[] | undefined;

function pickParam(value: ParamValue): string | null {
  const candidate = Array.isArray(value) ? value[0] : value;
  const trimmed = candidate?.trim();
  return trimmed ? trimmed : null;
}

/**
 * 旧档案页：写作台已内置左栏「档案」，这里只做跳转，保持旧链接可用。
 * 旧链接带 chapter 时保留，跳转后仍定位到对应章节。
 */
export default async function ArchivesPage({
  params,
  searchParams,
}: {
  params: Promise<{ novelId: string }>;
  searchParams: Promise<Record<string, ParamValue>>;
}) {
  const { novelId } = await params;
  const query = await searchParams;
  const search = new URLSearchParams({ tab: "archives" });
  const chapterId = pickParam(query.chapter) ?? pickParam(query.chapterId);
  if (chapterId) search.set("chapterId", chapterId);
  redirect(`/editor/${novelId}?${search.toString()}`);
}
