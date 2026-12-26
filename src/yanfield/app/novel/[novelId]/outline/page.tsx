import * as router from "next/navigation";

type ParamText = string | string[] | undefined;
type NovelRouteParams = Promise<{ novelId: string }>;
type OutlineQuery = Promise<{ chapterId?: string | string[]; chapter?: string | string[] }>;

function firstText(value: ParamText): string | null {
  const picked = Array.isArray(value) ? value.at(0) : value;
  const clean = picked ? picked.trim() : "";
  return clean.length > 0 ? clean : null;
}

/** 旧大纲页：写作台左栏已内置「章纲」，这里只负责把旧链接转成 tab=outline。 */
export default async function OutlineRedirect(context: { searchParams: OutlineQuery; params: NovelRouteParams }) {
  const query = await context.searchParams;
  const { novelId: id } = await context.params;
  const carried = firstText(query.chapter) ?? firstText(query.chapterId);
  const parts = ["tab=outline"];
  if (carried) parts.push(`chapterId=${encodeURIComponent(carried)}`);
  router.redirect(`/editor/${id}?${parts.join("&")}`);
}
