import * as router from "next/navigation";

type ParamText = string | string[] | undefined;
type NovelRouteParams = Promise<{ novelId: string }>;
type CodexQuery = Promise<Record<string, ParamText>>;

/** 旧设定页的 tab 取值 → 写作台「设定」左栏的分类键。 */
const TAB_TO_FOCUS: ReadonlyArray<readonly [string, string]> = [
  ["character", "characters"],
  ["characters", "characters"],
  ["world", "world"],
  ["worlds", "world"],
  ["foreshadow", "foreshadows"],
  ["foreshadows", "foreshadows"],
];

function lookupFocus(tab: string): string | null {
  const hit = TAB_TO_FOCUS.find(([key]) => key === tab);
  return hit ? hit[1] : null;
}

function firstText(input: ParamText): string | null {
  const first = Array.isArray(input) ? input.at(0) : input;
  if (first === undefined) return null;
  const text = first.trim();
  return text.length === 0 ? null : text;
}

/**
 * 旧设定页：写作台左栏已内置「设定」，这里只负责把旧链接转成 tab=codex，
 * 同时保留定位章节（chapter / chapterId）与聚焦分类（tab → focus / focus）。
 */
export default async function BibleRedirect(context: { searchParams: CodexQuery; params: NovelRouteParams }) {
  const { novelId } = await context.params;
  const query = await context.searchParams;
  const out = new URLSearchParams([["tab", "codex"]]);
  const chapter = firstText(query.chapter) ?? firstText(query.chapterId);
  if (chapter !== null) out.set("chapterId", chapter);
  const focus = lookupFocus(firstText(query.tab) ?? "") ?? firstText(query.focus);
  if (focus !== null) out.set("focus", focus);
  router.redirect(`/editor/${novelId}?${out.toString()}`);
}
