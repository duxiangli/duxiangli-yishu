import { redirect } from "next/navigation";

type ParamText = string | string[] | undefined;
type NovelRouteParams = Promise<{ novelId: string }>;
type ArchiveQuery = Promise<Record<string, ParamText>>;

function firstText(value: ParamText): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const text = raw?.trim();
  return text && text.length > 0 ? text : null;
}

/** 旧档案页：写作台左栏已内置「档案」，这里只负责把旧链接转成 tab=archives。 */
export default async function ArchiveRedirect(context: { searchParams: ArchiveQuery; params: NovelRouteParams }) {
  const route = await context.params;
  const query = await context.searchParams;
  const carried = firstText(query.chapter) ?? firstText(query.chapterId);
  const search = new URLSearchParams();
  search.append("tab", "archives");
  if (carried !== null) search.append("chapterId", carried);
  redirect(`/editor/${route.novelId}?${search.toString()}`);
}
